/// <reference path="./contributions-env.d.ts" />
import picomatch from "picomatch";
import { triggerRef, watch } from "vue";
import * as monaco from "monaco-editor";
import { ILanguageConfigurationService } from "monaco-editor/esm/vs/editor/common/languages/languageConfigurationRegistry.js";
import { StandaloneServices } from "monaco-editor/esm/vs/editor/standalone/browser/standaloneServices.js";
import { IStandaloneThemeService } from "monaco-editor/esm/vs/editor/standalone/common/standaloneTheme.js";
import { parse, type ParseError } from "jsonc-parser";
import * as textmate from "vscode-textmate";
import * as oniguruma from "vscode-oniguruma";
import onigWasmUrl from "vscode-oniguruma/release/onig.wasm?url";
import { activeContributions, type ContributedColorTheme } from "./contribution-state.ts";
import {
  clearSemanticTokenScopes,
  setSemanticTokenScopes,
  type SemanticTokenScopeContribution,
} from "./semantic-scopes.ts";
export {
  getContributedLanguageId,
  getContributedThemeName,
  getContributedFileIconClass,
} from "./contribution-state.ts";

export interface ExtensionContributionSnapshot {
  id: string;
  contributes: Record<string, unknown>;
  resources: Record<string, { contents: string; encoding: "utf8" | "base64"; mimeType: string }>;
  resolveResourceUrl?: (normalizedPath: string) => string | undefined;
  errors: { path: string; message: string }[];
}
interface LanguageContribution {
  id: string;
  aliases?: string[];
  extensions?: string[];
  filenames?: string[];
  filenamePatterns?: string[];
  firstLine?: string;
  configuration?: string;
}
interface GrammarContribution {
  language?: string;
  scopeName: string;
  path: string;
  injectTo?: string[];
  embeddedLanguages?: Record<string, string>;
  tokenTypes?: Record<string, string>;
  balancedBracketScopes?: string[];
  unbalancedBracketScopes?: string[];
}
interface ThemeContribution {
  id?: string;
  label: string;
  path: string;
  uiTheme: ContributedColorTheme["uiTheme"];
}
interface IconThemeContribution {
  id: string;
  label: string;
  path: string;
}
export interface ContributedSnippet {
  extensionId: string;
  language: string;
  name: string;
  prefixes: string[];
  body: string;
  description?: string;
  isFileTemplate?: boolean;
  actionId?: string;
}
export interface ContributionIssue {
  extensionId: string;
  kind: string;
  message: string;
}

// Monaco keeps languages and the Oniguruma runtime registered across a hot update of this module.
const shared: { wasmReady?: Promise<void>; registrations: number; languages: Set<string> } =
  import.meta.hot?.data["harness:contributions"] ?? { registrations: 0, languages: new Set() };
if (import.meta.hot) import.meta.hot.data["harness:contributions"] = shared;
import {
  normalizeContributionPath as normalizePath,
  resolveAssetIconPaths,
  resolveContributionAssetUrl,
  resolveExtensionAssetIconClass,
} from "./asset-icons.ts";
export { resolveExtensionAssetIconClass };
function relativeResource(base: string, path: string): string {
  return normalizePath(`${base.split("/").slice(0, -1).join("/")}/${path}`);
}
function cssContent(value: string): string {
  const decoded = value.replace(/\\([0-9a-f]{1,6})(?:\s)?/gi, (_match, hex: string) => {
    const code = parseInt(hex, 16);
    return String.fromCodePoint(
      code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? 0xfffd : code,
    );
  });
  return `"${Array.from(decoded, (character) => `\\${character.codePointAt(0)!.toString(16)} `).join("")}"`;
}
function readResource(snapshot: ExtensionContributionSnapshot, path: string): string {
  const resource = snapshot.resources[normalizePath(path)];
  if (!resource || resource.encoding !== "utf8")
    throw new Error(`Missing text contribution resource: ${path}`);
  return resource.contents;
}
function readJson(snapshot: ExtensionContributionSnapshot, path: string): any {
  const errors: ParseError[] = [];
  const result = parse(readResource(snapshot, path), errors, { allowTrailingComma: true });
  if (errors.length) throw new Error(`Invalid JSONC contribution: ${path} (${errors[0]!.error})`);
  return result;
}
function regex(
  value: string | { pattern: string; flags?: string } | undefined,
): RegExp | undefined {
  if (value === undefined) return undefined;
  return typeof value === "string" ? new RegExp(value) : new RegExp(value.pattern, value.flags);
}
function languageConfiguration(raw: any): monaco.languages.LanguageConfiguration {
  const pairs = (values: any[] | undefined) =>
    values?.map((pair) => (Array.isArray(pair) ? { open: pair[0], close: pair[1] } : pair));
  const indentationRules =
    raw.indentationRules &&
    Object.fromEntries(
      Object.entries(raw.indentationRules).map(([key, value]) => [key, regex(value as string)]),
    );
  const indentActions: Record<string, number> = {
    none: 0,
    indent: 1,
    indentOutdent: 2,
    outdent: 3,
  };
  return {
    ...raw,
    wordPattern: regex(raw.wordPattern),
    comments: raw.comments && {
      ...raw.comments,
      lineComment:
        typeof raw.comments.lineComment === "object"
          ? raw.comments.lineComment.comment
          : raw.comments.lineComment,
    },
    autoClosingPairs: pairs(raw.autoClosingPairs),
    surroundingPairs: pairs(raw.surroundingPairs),
    indentationRules,
    folding: raw.folding && {
      ...raw.folding,
      markers: raw.folding.markers && {
        start: regex(raw.folding.markers.start),
        end: regex(raw.folding.markers.end),
      },
    },
    onEnterRules: raw.onEnterRules?.map((rule: any) => ({
      ...rule,
      beforeText: regex(rule.beforeText),
      afterText: regex(rule.afterText),
      previousLineText: regex(rule.previousLineText),
      action: { ...rule.action, indentAction: indentActions[rule.action.indent] ?? 0 },
    })),
  };
}
class TokenState implements monaco.languages.IState {
  constructor(readonly stack: textmate.StateStack) {
  }
  clone(): TokenState {
    return this;
  }
  equals(other: monaco.languages.IState): boolean {
    return other instanceof TokenState && this.stack.equals(other.stack);
  }
}

function defaultTextMateTokenColors(kind: "dark" | "light"): textmate.IRawThemeSetting[] {
  const dark = kind === "dark";
  return [
    { scope: ["comment", "punctuation.definition.comment"], settings: { foreground: dark ? "#6A9955" : "#008000" } },
    { scope: ["string", "string.quoted", "string.template"], settings: { foreground: dark ? "#CE9178" : "#A31515" } },
    { scope: ["string.regexp"], settings: { foreground: dark ? "#D16969" : "#811F3F" } },
    { scope: ["constant.numeric"], settings: { foreground: dark ? "#B5CEA8" : "#098658" } },
    { scope: ["constant.language", "constant.character.escape"], settings: { foreground: dark ? "#569CD6" : "#0000FF" } },
    { scope: ["keyword.control", "keyword.operator.new", "keyword.operator.expression"], settings: { foreground: dark ? "#C586C0" : "#AF00DB" } },
    { scope: ["keyword", "storage", "storage.type", "storage.modifier"], settings: { foreground: dark ? "#569CD6" : "#0000FF" } },
    { scope: ["entity.name.type", "entity.name.class", "entity.name.interface", "support.type", "support.class"], settings: { foreground: dark ? "#4EC9B0" : "#267F99" } },
    { scope: ["entity.name.function", "support.function"], settings: { foreground: dark ? "#DCDCAA" : "#795E26" } },
    { scope: ["variable", "variable.other", "variable.parameter"], settings: { foreground: dark ? "#9CDCFE" : "#001080" } },
    { scope: ["variable.other.constant", "variable.other.enummember"], settings: { foreground: dark ? "#4FC1FF" : "#0070C1" } },
    { scope: ["entity.name.tag"], settings: { foreground: dark ? "#569CD6" : "#800000" } },
    { scope: ["entity.other.attribute-name"], settings: { foreground: dark ? "#9CDCFE" : "#E50000" } },
    { scope: ["markup.heading", "entity.name.section"], settings: { foreground: dark ? "#569CD6" : "#800000", fontStyle: "bold" } },
    { scope: ["markup.bold"], settings: { fontStyle: "bold" } },
    { scope: ["markup.italic"], settings: { fontStyle: "italic" } },
    { scope: ["markup.inline.raw"], settings: { foreground: dark ? "#CE9178" : "#800000" } },
  ];
}

export class ExtensionContributions {
  readonly issues: ContributionIssue[] = [];
  readonly snippets: ContributedSnippet[] = [];
  readonly availableThemes: { id: string; label: string; uiTheme: string; extensionId: string }[] =
    [];
  readonly availableIconThemes: { id: string; label: string; extensionId: string }[] = [];
  readonly availableProductIconThemes: { id: string; label: string; extensionId: string }[] = [];
  readonly customCssData: Record<string, unknown>[] = [];
  readonly registeredLanguages = new Map<string, LanguageContribution>();
  readonly breakpointLanguages = new Set<string>();
  readonly registeredGrammars = new Map<string, { extensionId: string; scopeName: string }>();
  private readonly subscriptions: { dispose(): void }[] = [];
  private readonly grammars = new Map<
    string,
    {
      snapshot: ExtensionContributionSnapshot;
      contribution: GrammarContribution;
      raw: textmate.IRawGrammar;
    }
  >();
  private readonly grammarEntries: {
    snapshot: ExtensionContributionSnapshot;
    contribution: GrammarContribution;
  }[] = [];
  private readonly themes = new Map<
    string,
    { snapshot: ExtensionContributionSnapshot; contribution: ThemeContribution }
  >();
  private readonly iconThemes = new Map<
    string,
    { snapshot: ExtensionContributionSnapshot; contribution: IconThemeContribution }
  >();
  private readonly productIconThemes = new Map<
    string,
    { snapshot: ExtensionContributionSnapshot; contribution: IconThemeContribution }
  >();
  private readonly cssValues = new Map<string, string>();
  private readonly contributedColors = new Map<string, { dark?: string; light?: string }>();
  private readonly jsonSchemas: { uri: string; fileMatch: string[]; schema?: Record<string, unknown> }[] = [];
  private readonly semanticScopes: SemanticTokenScopeContribution[] = [];
  private readonly semanticSuperTypes = new Map<string, string>();
  private readonly semanticModifiers = new Set<string>();
  private registry!: textmate.Registry;
  private iconStyle: HTMLStyleElement | undefined;
  private contributedIconStyle: HTMLStyleElement | undefined;
  private productIconStyle: HTMLStyleElement | undefined;
  private iconData: any;
  private iconClassPrefix = "";
  private appliedColorTheme: ContributedColorTheme | undefined;
  private defaultThemeName: string | undefined;
  private themeKind: "dark" | "light";
  private readonly root: HTMLElement | undefined;
  private disposed = false;
  private readonly namePrefix = `vscode-contribution-${++shared.registrations}`;

  constructor(options: { themeKind?: "dark" | "light"; colorTarget?: HTMLElement } = {}) {
    this.themeKind = options.themeKind ?? "dark";
    this.root =
      options.colorTarget ??
      (typeof document !== "undefined" ? document.documentElement : undefined);
  }

  async load(
    snapshots: readonly ExtensionContributionSnapshot[],
    options: {
      theme?: string;
      iconTheme?: string;
      getMaxTokenizationLineLength?: (languageId: string) => number | undefined;
    } = {},
  ): Promise<void> {
    shared.wasmReady ??= fetch(onigWasmUrl).then((response) => {
      if (!response.ok) throw new Error(`Cannot load Oniguruma WASM: ${response.status}`);
      return oniguruma.loadWASM(response);
    });
    await shared.wasmReady;
    for (const snapshot of snapshots) {
      for (const contribution of (snapshot.contributes.breakpoints ?? []) as {
        language?: string;
        when?: string;
      }[]) {
        if (typeof contribution.language === "string" && !contribution.when) {
          this.breakpointLanguages.add(contribution.language);
        }
      }
      this.issues.push(
        ...snapshot.errors.map((error) => ({
          extensionId: snapshot.id,
          kind: "resource",
          message: `${error.path}: ${error.message}`,
        })),
      );
      for (const language of (snapshot.contributes.languages ?? []) as LanguageContribution[]) {
        const previous = this.registeredLanguages.get(language.id);
        this.registeredLanguages.set(language.id, {
          ...previous,
          ...language,
          extensions: [...(previous?.extensions ?? []), ...(language.extensions ?? [])],
          filenames: [...(previous?.filenames ?? []), ...(language.filenames ?? [])],
          filenamePatterns: [
            ...(previous?.filenamePatterns ?? []),
            ...(language.filenamePatterns ?? []),
          ],
        });
        const signature = JSON.stringify(language);
        if (!shared.languages.has(signature)) {
          // Monaco only checks whether `configuration` is set, so the manifest path is passed as is.
          monaco.languages.register(language as monaco.languages.ILanguageExtensionPoint);
          shared.languages.add(signature);
        }
        if (language.configuration)
          this.attempt(snapshot, "languages", () => {
            const configuration = languageConfiguration(
              readJson(snapshot, language.configuration!),
            );
            this.subscriptions.push(
              // Monaco installs some standalone language rules lazily at priority 100.
              StandaloneServices.get(ILanguageConfigurationService).register(
                language.id,
                configuration,
                101,
              ),
            );
          });
      }
      for (const contribution of (snapshot.contributes.grammars ?? []) as GrammarContribution[])
        this.attempt(snapshot, "grammars", () => {
          const raw = textmate.parseRawGrammar(
            readResource(snapshot, contribution.path),
            contribution.path,
          );
          this.grammars.set(contribution.scopeName, { snapshot, contribution, raw });
          this.grammarEntries.push({ snapshot, contribution });
        });
      this.semanticScopes.push(
        ...((snapshot.contributes.semanticTokenScopes ?? []) as SemanticTokenScopeContribution[]),
      );
      for (const item of (snapshot.contributes.semanticTokenTypes ?? []) as {
        id?: string;
        superType?: string;
      }[]) {
        if (typeof item?.id === "string" && typeof item?.superType === "string") {
          this.semanticSuperTypes.set(item.id, item.superType);
        }
      }
      for (const item of (snapshot.contributes.semanticTokenModifiers ?? []) as { id?: string }[]) {
        if (typeof item?.id === "string") this.semanticModifiers.add(item.id);
      }
      for (const cssPath of (snapshot.contributes.css ?? []) as unknown[]) {
        if (typeof cssPath === "string" && cssPath) {
          this.attempt(snapshot, "css", () => {
            this.customCssData.push(readJson(snapshot, cssPath));
          });
        }
      }
      for (const color of (snapshot.contributes.colors ?? []) as {
        id?: string;
        defaults?: { dark?: string; light?: string };
      }[]) {
        if (typeof color?.id === "string" && color.id && color.defaults) {
          this.contributedColors.set(color.id, color.defaults);
        }
      }
      const icons = snapshot.contributes.icons as
        | Record<string, { default?: { fontPath?: string; fontCharacter?: string } | string }>
        | undefined;
      if (typeof document !== "undefined") {
        const rules: string[] = [];
        if (icons && typeof icons === "object") {
          const loadedFonts = new Map<string, string>();
          for (const [iconId, def] of Object.entries(icons)) {
            if (!def?.default || typeof def.default !== "object") continue;
            const fontPath = def.default.fontPath;
            const fontChar = def.default.fontCharacter;
            if (typeof fontPath !== "string" || typeof fontChar !== "string") continue;
            const normalized = normalizePath(fontPath);
            const fontUrl = resolveContributionAssetUrl(snapshot, normalized);
            if (!fontUrl) continue;
            let family = loadedFonts.get(normalized);
            if (!family) {
              family = `${this.namePrefix}-icon-${snapshot.id.replace(/[^a-z0-9_-]/gi, "-")}-${loadedFonts.size}`;
              loadedFonts.set(normalized, family);
              rules.push(`@font-face{font-family:${JSON.stringify(family)};src:url(${JSON.stringify(fontUrl)})}`);
            }
            const safeId = iconId.replace(/[^a-z0-9_-]/gi, "-");
            rules.push(
              `.codicon-${safeId}::before,.i-codicon-${safeId}::before{content:${cssContent(fontChar)};font-family:${JSON.stringify(family)}!important;font-style:normal;font-weight:normal}`,
            );
          }
        }
        const seenAssetClasses = new Set<string>();
        const registerAssetIcon = (icon: unknown, mask: boolean) => {
          const className = resolveExtensionAssetIconClass(snapshot, icon, { mask });
          if (!className || seenAssetClasses.has(className)) return;
          const paths = resolveAssetIconPaths(snapshot, icon);
          if (!paths?.dark) return;
          const darkUrlRaw = resolveContributionAssetUrl(snapshot, paths.dark);
          if (!darkUrlRaw) return;
          seenAssetClasses.add(className);
          const darkUrl = JSON.stringify(darkUrlRaw);
          const darkAsset = snapshot.resources[paths.dark];
          const isSvg = darkAsset ? darkAsset.mimeType === "image/svg+xml" : paths.dark.toLowerCase().endsWith(".svg");
          const useMask = mask && isSvg && paths.dark === paths.light;
          if (useMask) {
            rules.push(
              `.${className}{display:inline-block;width:1em;height:1em;vertical-align:middle;background-color:currentColor;-webkit-mask:url(${darkUrl}) no-repeat center/contain;mask:url(${darkUrl}) no-repeat center/contain}`,
            );
          } else {
            rules.push(
              `.${className}{display:inline-block;width:1em;height:1em;vertical-align:middle;background:url(${darkUrl}) no-repeat center/contain}`,
            );
            if (paths.light && paths.light !== paths.dark) {
              const lightUrlRaw = resolveContributionAssetUrl(snapshot, paths.light);
              if (lightUrlRaw) {
                rules.push(
                  `:root[data-theme="light"] .${className}{background-image:url(${JSON.stringify(lightUrlRaw)})}`,
                );
              }
            }
          }
        };
        const viewsContainers = snapshot.contributes.viewsContainers as
          | Record<string, readonly { icon?: unknown }[] | undefined>
          | undefined;
        if (viewsContainers && typeof viewsContainers === "object") {
          for (const list of [
            viewsContainers.activitybar,
            viewsContainers.panel,
            viewsContainers.secondarySidebar,
          ]) {
            for (const container of list ?? []) registerAssetIcon(container?.icon, true);
          }
        }
        for (const command of (snapshot.contributes.commands ?? []) as readonly { icon?: unknown }[]) {
          registerAssetIcon(command?.icon, false);
        }
        for (const submenu of (snapshot.contributes.submenus ?? []) as readonly { icon?: unknown }[]) {
          registerAssetIcon(submenu?.icon, false);
        }
        if (rules.length) {
          this.contributedIconStyle ??= document.createElement("style");
          this.contributedIconStyle.textContent +=
            (this.contributedIconStyle.textContent ? "\n" : "") + rules.join("\n");
          if (!this.contributedIconStyle.isConnected) document.head.append(this.contributedIconStyle);
        }
      }
      for (const validation of (snapshot.contributes.jsonValidation ?? []) as {
        fileMatch?: string | string[];
        url?: string;
      }[]) {
        if (typeof validation?.url !== "string" || !validation.url) continue;
        const fileMatch = Array.isArray(validation.fileMatch)
          ? validation.fileMatch.filter((m): m is string => typeof m === "string")
          : typeof validation.fileMatch === "string"
            ? [validation.fileMatch]
            : [];
        if (!fileMatch.length) continue;
        if (/^https?:\/\//i.test(validation.url)) {
          this.jsonSchemas.push({ uri: validation.url, fileMatch });
        } else if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(validation.url)) {
          this.attempt(snapshot, "jsonValidation", () => {
            const schema = readJson(snapshot, validation.url!);
            this.jsonSchemas.push({
              uri: `extension://${snapshot.id}/${validation.url!.replace(/^\.\//, "")}`,
              fileMatch,
              schema,
            });
          });
        }
      }
      for (const contribution of (snapshot.contributes.themes ?? []) as ThemeContribution[]) {
        const id = contribution.id ?? contribution.label;
        this.themes.set(id, { snapshot, contribution });
        this.availableThemes.push({
          id,
          label: contribution.label,
          uiTheme: contribution.uiTheme,
          extensionId: snapshot.id,
        });
      }
      for (const contribution of (snapshot.contributes.iconThemes ??
        []) as IconThemeContribution[]) {
        this.iconThemes.set(contribution.id, { snapshot, contribution });
        this.availableIconThemes.push({
          id: contribution.id,
          label: contribution.label,
          extensionId: snapshot.id,
        });
      }
      for (const contribution of (snapshot.contributes.productIconThemes ??
        []) as IconThemeContribution[]) {
        this.productIconThemes.set(contribution.id, { snapshot, contribution });
        this.availableProductIconThemes.push({
          id: contribution.id,
          label: contribution.label,
          extensionId: snapshot.id,
        });
      }
      for (const contribution of (snapshot.contributes.snippets ?? []) as {
        language: string;
        path: string;
      }[])
        this.attempt(snapshot, "snippets", () => {
          for (const [name, value] of Object.entries(readJson(snapshot, contribution.path)) as [
            string,
            any,
          ][]) {
            if (value.body === undefined || (value.prefix === undefined && !value.isFileTemplate))
              continue;
            const languages = contribution.language
              ? [contribution.language]
              : String(value.scope ?? "")
                  .split(",")
                  .map((item) => item.trim())
                  .filter(Boolean);
            for (const language of languages)
              this.snippets.push({
                extensionId: snapshot.id,
                language,
                name,
                prefixes:
                  value.prefix === undefined
                    ? []
                    : Array.isArray(value.prefix)
                      ? value.prefix
                      : [value.prefix],
                isFileTemplate: value.isFileTemplate === true,
                body: Array.isArray(value.body) ? value.body.join("\n") : value.body,
                description: Array.isArray(value.description)
                  ? value.description.join("\n")
                  : value.description,
              });
          }
        });
    }
    this.registry = new textmate.Registry({
      onigLib: Promise.resolve({
        createOnigScanner: oniguruma.createOnigScanner,
        createOnigString: oniguruma.createOnigString,
      }),
      loadGrammar: async (scope) => this.grammars.get(scope)?.raw ?? null,
      getInjections: (scope) =>
        [...this.grammars]
          .filter(([, entry]) => entry.contribution.injectTo?.includes(scope))
          .map(([name]) => name),
    });
    for (const { contribution, snapshot } of this.grammarEntries) {
      if (!contribution.language) continue;
      try {
        const language = contribution.language;
        const injectedLanguages = this.grammarEntries
          .filter((entry) => entry.contribution.injectTo?.includes(contribution.scopeName))
          .map((entry) => entry.contribution.embeddedLanguages);
        const embeddedLanguages = Object.fromEntries(
          Object.entries(
            Object.assign({}, contribution.embeddedLanguages, ...injectedLanguages) as Record<
              string,
              string
            >,
          ).map(([scope, id]) => [scope, monaco.languages.getEncodedLanguageId(id)]),
        );
        const tokenTypes = Object.fromEntries(
          Object.entries(contribution.tokenTypes ?? {}).map(([scope, kind]) => [
            scope,
            ({ other: 0, comment: 1, string: 2, regex: 3 } as Record<string, 0 | 1 | 2 | 3>)[
              kind
            ] ?? 0,
          ]),
        );
        const grammar = await this.registry.loadGrammarWithConfiguration(
          contribution.scopeName,
          monaco.languages.getEncodedLanguageId(language),
          {
            embeddedLanguages,
            tokenTypes,
            balancedBracketSelectors: contribution.balancedBracketScopes,
            unbalancedBracketSelectors: contribution.unbalancedBracketScopes,
          },
        );
        if (!grammar) throw new Error(`Cannot load grammar ${contribution.scopeName}`);
        this.registeredGrammars.set(language, {
          extensionId: snapshot.id,
          scopeName: contribution.scopeName,
        });
        const readLineLimit = () => {
          const limit = options.getMaxTokenizationLineLength?.(language);
          return typeof limit === "number" && Number.isInteger(limit) && limit >= 0
            ? limit
            : 20_000;
        };
        let lineLimit = readLineLimit();
        const provider: monaco.languages.TokensProvider & monaco.languages.EncodedTokensProvider = {
          getInitialState: () => new TokenState(textmate.INITIAL),
          tokenize: (line, state) => {
            if (line.length >= lineLimit) {
              return { tokens: [{ startIndex: 0, scopes: "" }], endState: state };
            }
            const result = grammar.tokenizeLine(line, (state as TokenState).stack);
            return {
              tokens: result.tokens.map((token) => ({
                startIndex: token.startIndex,
                scopes: token.scopes.join(" "),
              })),
              endState: new TokenState(result.ruleStack),
            };
          },
          tokenizeEncoded: (line, state) => {
            if (line.length >= lineLimit) {
              return {
                tokens: grammar.tokenizeLine2("", textmate.INITIAL).tokens,
                endState: state,
              };
            }
            const result = grammar.tokenizeLine2(line, (state as TokenState).stack);
            return { tokens: result.tokens, endState: new TokenState(result.ruleStack) };
          },
        };
        // Cancel Monaco factories that can otherwise overwrite the synchronous TextMate provider later.
        this.subscriptions.push(
          monaco.languages.registerTokensProviderFactory(language, { create: () => provider }),
        );
        const jsonDefaults = monaco.languages.json?.jsonDefaults;
        if (language === "json" && jsonDefaults?.modeConfiguration.tokens) {
          // Monaco's JSON service installs its own tokenizer when the first JSON editor opens.
          jsonDefaults.setModeConfiguration({ ...jsonDefaults.modeConfiguration, tokens: false });
          this.subscriptions.push({
            dispose() {
              jsonDefaults.setModeConfiguration({ ...jsonDefaults.modeConfiguration, tokens: true });
            },
          });
        }
        let registration = monaco.languages.setTokensProvider(language, provider);
        const stop = watch(readLineLimit, (limit) => {
          lineLimit = limit;
          registration.dispose();
          registration = monaco.languages.setTokensProvider(language, provider);
        });
        this.subscriptions.push({
          dispose() {
            stop();
            registration.dispose();
          },
        });
      } catch (error) {
        this.issues.push({ extensionId: snapshot.id, kind: "grammars", message: String(error) });
      }
    }
    for (const language of new Set(this.snippets.map((snippet) => snippet.language))) {
      const provider: monaco.languages.CompletionItemProvider & { _debugDisplayName: string } = {
        _debugDisplayName: "VS Code contributed snippets",
        provideCompletionItems: (model, position) => {
          const word = model.getWordUntilPosition(position);
          const range = new monaco.Range(
            position.lineNumber,
            word.startColumn,
            position.lineNumber,
            word.endColumn,
          );
          return {
            suggestions: this.snippets
              .filter((snippet) => snippet.language === model.getLanguageId())
              .flatMap((snippet) =>
                snippet.prefixes.map((prefix) => ({
                  label: prefix,
                  detail: snippet.name,
                  documentation: snippet.description,
                  kind: monaco.languages.CompletionItemKind.Snippet,
                  insertText: snippet.body,
                  insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
                  range: model
                    .getLineContent(position.lineNumber)
                    .slice(0, position.column - 1)
                    .endsWith(prefix)
                    ? new monaco.Range(
                        position.lineNumber,
                        position.column - prefix.length,
                        position.lineNumber,
                        position.column,
                      )
                    : range,
                })),
              ),
          };
        },
      };
      this.subscriptions.push(monaco.languages.registerCompletionItemProvider(language, provider));
    }
    for (const [index, snippet] of this.snippets.entries()) {
      if (!snippet.isFileTemplate) continue;
      snippet.actionId = `${this.namePrefix}.fillFile.${index}`;
      this.subscriptions.push(
        monaco.editor.addEditorAction({
          id: snippet.actionId,
          label: `Fill File: ${snippet.description ?? snippet.name}`,
          contextMenuGroupId: "9_snippets",
          precondition: `editorLangId == ${snippet.language}`,
          run: (editor) => {
            const model = editor.getModel();
            if (!model) return;
            const controller = editor.getContribution<{
              insert(template: string): void;
              dispose(): void;
            }>("snippetController2");
            if (!controller) throw new Error("Monaco snippet insertion is unavailable");
            editor.setSelection(model.getFullModelRange());
            controller.insert(snippet.body);
          },
        }),
      );
    }
    if (this.jsonSchemas.length) {
      monaco.languages.json?.jsonDefaults?.setDiagnosticsOptions({
        validate: true,
        schemas: this.jsonSchemas,
      });
    }
    if (this.customCssData.length) {
      const dataProviders = Object.fromEntries(
        this.customCssData.map((data, index) => [`ext-css-${index}`, data]),
      );
      (monaco.languages as any).css?.cssDefaults?.setOptions?.({
        data: { useDefaultDataProvider: true, dataProviders },
      });
    }
    if (snapshots.some((snapshot) => snapshot.id.toLowerCase() === "vscode.typescript-language-features")) {
      const ts = monaco.languages.typescript;
      const disabledMode = {
        completionItems: false,
        hovers: false,
        documentSymbols: false,
        definitions: false,
        references: false,
        documentHighlights: false,
        rename: false,
        diagnostics: false,
        documentRangeFormattingEdits: false,
        signatureHelp: false,
        onTypeFormattingEdits: false,
        codeActions: false,
        inlayHints: false,
      };
      for (const defaults of [ts?.typescriptDefaults, ts?.javascriptDefaults]) {
        if (!defaults) continue;
        const previousMode = { ...defaults.modeConfiguration };
        const previousDiagnostics = { ...defaults.getDiagnosticsOptions() };
        defaults.setModeConfiguration(disabledMode);
        defaults.setDiagnosticsOptions({
          ...previousDiagnostics,
          noSemanticValidation: true,
          noSyntaxValidation: true,
          noSuggestionDiagnostics: true,
        });
        this.subscriptions.push({
          dispose() {
            defaults.setModeConfiguration(previousMode);
            defaults.setDiagnosticsOptions(previousDiagnostics);
          },
        });
      }
    }
    if (options.theme && this.themes.has(options.theme)) this.setTheme(options.theme);
    else this.setDefaultTheme(this.themeKind);
    const defaultIconTheme = options.iconTheme ?? "vs-seti";
    if (this.iconThemes.has(defaultIconTheme)) this.setIconTheme(defaultIconTheme);
    activeContributions.value = this;
  }

  private attempt(snapshot: ExtensionContributionSnapshot, kind: string, action: () => void): void {
    try {
      action();
    } catch (error) {
      this.issues.push({ extensionId: snapshot.id, kind, message: String(error) });
    }
  }

  getLanguageId(path: string, firstLine = ""): string | undefined {
    const name = path.replaceAll("\\", "/").split("/").at(-1)!.toLowerCase();
    const values = [...this.registeredLanguages.values()];
    const filename = values.find((language) =>
      language.filenames?.some((file) => file.toLowerCase() === name),
    );
    if (filename) return filename.id;
    const pattern = values
      .flatMap((language) =>
        (language.filenamePatterns ?? []).map((glob) => ({ language, glob })),
      )
      .filter(({ glob }) =>
        picomatch(glob, { dot: true, nocase: true })(glob.includes("/") ? path : name),
      )
      .sort((a, b) => b.glob.length - a.glob.length)[0];
    if (pattern) return pattern.language.id;
    const extension = values
      .flatMap((language) => (language.extensions ?? []).map((suffix) => ({ language, suffix })))
      .filter(({ suffix }) => name.endsWith(suffix.toLowerCase()))
      .sort((a, b) => b.suffix.length - a.suffix.length)[0];
    if (extension) return extension.language.id;
    return values.find(
      (language) => language.firstLine && regex(language.firstLine)?.test(firstLine),
    )?.id;
  }

  get colorTheme(): ContributedColorTheme | undefined {
    return this.appliedColorTheme;
  }

  get themeName(): string | undefined {
    return this.appliedColorTheme
      ? this.monacoThemeName(this.appliedColorTheme.id)
      : this.defaultThemeName;
  }

  private monacoThemeName(id: string): string {
    return `${this.namePrefix}-${id.replace(/[^a-z0-9-]/gi, "-")}`;
  }

  setDefaultTheme(kind: "dark" | "light"): void {
    const ids = kind === "dark" ? ["Dark 2026", "Dark+"] : ["Light 2026", "Light+"];
    const id = ids.find((candidate) => this.themes.has(candidate));
    if (id) {
      this.setTheme(id);
      return;
    }
    for (const [name, value] of this.cssValues)
      if (this.root?.style.getPropertyValue(name) === value) this.root.style.removeProperty(name);
    this.cssValues.clear();
    this.appliedColorTheme = undefined;
    this.defaultThemeName = undefined;
    this.themeKind = kind;
    monaco.editor.setTheme(kind === "dark" ? "vs-dark" : "vs");
    const theme = StandaloneServices.get(IStandaloneThemeService).getColorTheme();
    const tokenColors = this.registeredGrammars.size > 0 ? defaultTextMateTokenColors(kind) : [];
    this.registry.setTheme({
      settings: [
        {
          settings: {
            foreground: theme.getColor("editor.foreground")?.toString(),
            background: theme.getColor("editor.background")?.toString(),
          },
        },
        ...tokenColors,
      ],
    });
    if (tokenColors.length > 0) {
      const themeName = `${this.namePrefix}-default-${kind}`;
      monaco.editor.defineTheme(themeName, {
        base: kind === "dark" ? "vs-dark" : "vs",
        inherit: true,
        rules: setSemanticTokenScopes(
          this,
          this.semanticScopes,
          tokenColors,
          this.namePrefix,
          this.semanticSuperTypes,
        ),
        colors: {},
        encodedTokensColors: this.registry.getColorMap().slice(1),
      });
      this.defaultThemeName = themeName;
      monaco.editor.setTheme(themeName);
      monaco.languages.setColorMap(this.registry.getColorMap());
    } else {
      monaco.languages.setColorMap(null);
      setSemanticTokenScopes(this, this.semanticScopes, [], this.namePrefix, this.semanticSuperTypes);
    }
    for (const [key, defaults] of this.contributedColors) {
      const color = kind === "light" ? defaults.light : defaults.dark;
      if (typeof color !== "string" || !this.root) continue;
      const prop = `--vscode-${key.replaceAll(".", "-")}`;
      this.root.style.setProperty(prop, color);
      this.cssValues.set(prop, color);
    }
    if (activeContributions.value === this) triggerRef(activeContributions);
  }

  setTheme(id: string): void {
    const entry = this.themes.get(id);
    if (!entry) throw new Error(`Unknown contributed color theme: ${id}`);
    const loading = new Set<string>();
    const read = (path: string): any => {
      const key = normalizePath(path);
      if (loading.has(key)) throw new Error(`Circular color theme include: ${key}`);
      loading.add(key);
      const data = readJson(entry.snapshot, key);
      const parent =
        typeof data.include === "string" ? read(relativeResource(key, data.include)) : {};
      loading.delete(key);
      if (typeof data.tokenColors === "string")
        throw new Error(`External token-color plist is not supported: ${data.tokenColors}`);
      return {
        ...parent,
        ...data,
        colors: { ...parent.colors, ...data.colors },
        tokenColors: [...(parent.tokenColors ?? []), ...(data.tokenColors ?? [])],
      };
    };
    const data = read(entry.contribution.path);
    const uiTheme = entry.contribution.uiTheme;
    const themeName = this.monacoThemeName(id);
    this.registry.setTheme({
      name: id,
      settings: [
        {
          settings: {
            foreground: data.colors["editor.foreground"],
            background: data.colors["editor.background"],
          },
        },
        ...data.tokenColors,
      ],
    });
    monaco.editor.defineTheme(themeName, {
      base: uiTheme,
      inherit: true,
      rules: setSemanticTokenScopes(
        this,
        this.semanticScopes,
        data.tokenColors,
        this.namePrefix,
        this.semanticSuperTypes,
      ),
      colors: data.colors,
      encodedTokensColors: this.registry.getColorMap().slice(1),
    });
    monaco.editor.setTheme(themeName);
    monaco.languages.setColorMap(this.registry.getColorMap());
    if (this.root) {
      const aliases: Record<string, string> = {
        bg: "editor.background",
        surface: "sideBar.background",
        raised: "editorWidget.background",
        input: "input.background",
        "input-fg": "input.foreground",
        "control-border": "input.border",
        "input-placeholder": "input.placeholderForeground",
        border: "panel.border",
        fg: "foreground",
        strong: "editor.foreground",
        muted: "descriptionForeground",
        subtle: "descriptionForeground",
        accent: "textLink.foreground",
        button: "button.background",
        "button-fg": "button.foreground",
        "button-border": "button.border",
        "button-hover": "button.hoverBackground",
        "button-secondary": "button.secondaryBackground",
        "button-secondary-fg": "button.secondaryForeground",
        "button-secondary-hover": "button.secondaryHoverBackground",
        "button-secondary-border": "button.secondaryBorder",
        dropdown: "dropdown.background",
        "dropdown-fg": "dropdown.foreground",
        "dropdown-border": "dropdown.border",
        "dropdown-list": "dropdown.listBackground",
        selected: "list.inactiveSelectionBackground",
        "selected-fg": "list.inactiveSelectionForeground",
        "active-selection": "list.activeSelectionBackground",
        "active-selection-fg": "list.activeSelectionForeground",
        "selection-border": "focusBorder",
        "sash-hover-border": "sash.hoverBorder",
        "editor-group-drop-background": "editorGroup.dropBackground",
        hover: "list.hoverBackground",
        "quick-input-focus-bg": "quickInputList.focusBackground",
        "quick-input-focus-fg": "quickInputList.focusForeground",
        "menu-selection": "menu.selectionBackground",
        "menu-selection-fg": "menu.selectionForeground",
        "error-bg": "inputValidation.errorBackground",
        "error-border": "inputValidation.errorBorder",
        "error-fg": "inputValidation.errorForeground",
        "error-inline-fg": "errorForeground",
        code: "textCodeBlock.background",
        shadow: "widget.shadow",
        "drop-background": "list.dropBackground",
        "editor-group-drop-background": "editorGroup.dropBackground",
        "warning-fg": "editorWarning.foreground",
        "warning-bg": "inputValidation.warningBackground",
        "warning-text-fg": "inputValidation.warningForeground",
        "warning-border": "inputValidation.warningBorder",
        "info-bg": "inputValidation.infoBackground",
        "info-fg": "inputValidation.infoForeground",
        "info-border": "inputValidation.infoBorder",
        "text-selection": "selection.background",
        "scrollbar-thumb": "scrollbarSlider.background",
        "scrollbar-thumb-hover": "scrollbarSlider.hoverBackground",
        "scrollbar-thumb-active": "scrollbarSlider.activeBackground",
        "tree-indent-guide": "tree.indentGuidesStroke",
        "tree-indent-guide-inactive": "tree.inactiveIndentGuidesStroke",
      };
      const highContrast = uiTheme === "hc-black" || uiTheme === "hc-light";
      const colors: Record<string, string> = { ...data.colors };
      const contrastAliases: Record<string, string> = {
        surface: "editor.background",
        border: "contrastBorder",
        "control-border": "input.border",
        "contrast-active-border": "contrastActiveBorder",
        subtle: "descriptionForeground",
        hover: "list.hoverBackground",
        "quick-input-focus-bg": "quickInputList.focusBackground",
        "quick-input-focus-fg": "quickInputList.focusForeground",
        "activity-border": "foreground",
        "tab-top-border": "contrastActiveBorder",
        "tab-unfocused-active-bg": "editor.background",
        "tab-unfocused-inactive-fg": "disabledForeground",
        "editor-group-border": "contrastBorder",
        "panel-active-border": "contrastActiveBorder",
        "sash-hover-border": "sash.hoverBorder",
        "editor-group-drop-background": "editorGroup.dropBackground",
        "menu-selection": "menu.selectionBackground",
        code: "textCodeBlock.background",
        shadow: "widget.shadow",
      };
      let contrastValues: Record<string, string> = {};
      if (highContrast) {
        const theme = StandaloneServices.get(IStandaloneThemeService).getColorTheme();
        for (const key of [
          ...Object.values(aliases),
          ...Object.values(contrastAliases),
        ]) {
          const color = theme.getColor(key);
          if (color && !Object.hasOwn(colors, key)) colors[key] = color.toString();
        }
        const buttonBackground = theme.getColor("button.background");
        if (
          !data.colors["button.foreground"] &&
          (!buttonBackground || buttonBackground.isTransparent()) &&
          colors.foreground
        ) {
          colors["button.foreground"] = colors.foreground;
        }
        contrastValues = {
          selected: "transparent",
          "active-selection": "transparent",
          "selected-fg": colors.foreground!,
          "active-selection-fg": colors.foreground!,
          button: "transparent",
          "button-hover": "transparent",
          "drop-background": "transparent",
          "quick-input-focus-fg": colors.foreground!,
          "tab-unfocused-border-opacity": "100%",
          ...Object.fromEntries(
            Object.entries(contrastAliases).map(([alias, key]) => [
              alias,
              colors[key] ?? (key.endsWith("Foreground") ? colors.foreground! : "transparent"),
            ]),
          ),
        };
      }
      const baseContributedColors = Object.fromEntries(
        Array.from(this.contributedColors.entries())
          .map(([key, defaults]) => [
            `--vscode-${key.replaceAll(".", "-")}`,
            uiTheme === "vs" || uiTheme === "hc-light" ? defaults.light : defaults.dark,
          ])
          .filter(([, color]) => typeof color === "string"),
      );
      const values = {
        ...baseContributedColors,
        ...Object.fromEntries(
          Object.entries(colors)
            .filter(([, color]) => typeof color === "string")
            .map(([key, color]) => [`--vscode-${key.replaceAll(".", "-")}`, color]),
        ),
        ...Object.fromEntries(
          Object.entries(contrastValues).map(([alias, color]) => [`--${alias}`, color]),
        ),
        ...Object.fromEntries(
          Object.entries(aliases)
            .filter(([, key]) => typeof colors[key] === "string")
            .map(([alias, key]) => [`--${alias}`, colors[key]]),
        ),
      };
      for (const name of this.cssValues.keys())
        if (!(name in values)) this.root.style.removeProperty(name);
      this.cssValues.clear();
      for (const [name, value] of Object.entries(values)) {
        this.root.style.setProperty(name, value as string);
        this.cssValues.set(name, value as string);
      }
    }
    this.appliedColorTheme = { id, uiTheme };
    this.themeKind = uiTheme === "vs" || uiTheme === "hc-light" ? "light" : "dark";
    if (activeContributions.value === this) triggerRef(activeContributions);
  }

  setIconTheme(id: string): void {
    const entry = this.iconThemes.get(id);
    if (!entry) throw new Error(`Unknown contributed file icon theme: ${id}`);
    const data = readJson(entry.snapshot, entry.contribution.path);
    this.iconData = data;
    this.iconClassPrefix = `i-${this.namePrefix}-icon-`;
    const resourceUrl = (path: string) => {
      const url = resolveContributionAssetUrl(
        entry.snapshot,
        relativeResource(entry.contribution.path, path),
      );
      if (!url) throw new Error(`Missing icon asset: ${path}`);
      return url;
    };
    const css: string[] = [];
    for (const font of data.fonts ?? [])
      css.push(
        `@font-face{font-family:${JSON.stringify(this.namePrefix + font.id)};src:${font.src.map((source: any) => `url(${JSON.stringify(resourceUrl(source.path))}) format(${JSON.stringify(source.format)})`).join(",")};font-weight:${font.weight ?? "normal"};font-style:${font.style ?? "normal"}}`,
      );
    for (const [key, definition] of Object.entries(data.iconDefinitions ?? {}) as [string, any][]) {
      const selector = `.${this.iconClassPrefix}${key.replace(/[^a-z0-9_-]/gi, "-")}`;
      if (definition.iconPath) {
        const rawUrl = resolveContributionAssetUrl(
          entry.snapshot,
          relativeResource(entry.contribution.path, definition.iconPath),
        );
        if (!rawUrl) continue;
        const url = JSON.stringify(rawUrl);
        css.push(
          data.usesCurrentColor
            ? `${selector}{display:inline-block;width:1em;height:1em;vertical-align:middle;flex-shrink:0;forced-color-adjust:preserve-parent-color;background:currentColor!important;mask:url(${url}) center/contain no-repeat!important}`
            : `${selector}{display:inline-block;width:1em;height:1em;vertical-align:middle;flex-shrink:0;background-image:url(${url})!important;background-size:contain;background-repeat:no-repeat;background-position:center;mask:none!important}`,
        );
      } else if (definition.fontCharacter) {
        const font =
          data.fonts?.find((item: any) => item.id === definition.fontId) ?? data.fonts?.[0];
        css.push(
          `${selector}{display:inline-block;width:1em;height:1em;vertical-align:middle;flex-shrink:0;mask:none!important;background:none!important;color:${definition.fontColor ?? "inherit"}!important}${selector}::before{content:${cssContent(definition.fontCharacter)};font-family:${JSON.stringify(this.namePrefix + font?.id)};font-size:${definition.fontSize ?? font?.size ?? "150%"}}`,
        );
      }
    }
    this.iconStyle?.remove();
    this.iconStyle = document.createElement("style");
    this.iconStyle.dataset.vscodeIconTheme = id;
    this.iconStyle.textContent = css.join("\n");
    document.head.appendChild(this.iconStyle);
    if (activeContributions.value === this) triggerRef(activeContributions);
  }

  clearIconTheme(): void {
    if (!this.iconData && !this.iconStyle) return;
    this.iconData = undefined;
    this.iconStyle?.remove();
    this.iconStyle = undefined;
    if (activeContributions.value === this) triggerRef(activeContributions);
  }

  get hidesExplorerArrows(): boolean {
    return Boolean(this.iconData?.hidesExplorerArrows);
  }

  setProductIconTheme(id: string): void {
    const entry = this.productIconThemes.get(id);
    if (!entry) throw new Error(`Unknown contributed product icon theme: ${id}`);
    const data = readJson(entry.snapshot, entry.contribution.path);
    const resourceUrl = (path: string) => {
      const url = resolveContributionAssetUrl(
        entry.snapshot,
        relativeResource(entry.contribution.path, path),
      );
      if (!url) throw new Error(`Missing product icon asset: ${path}`);
      return url;
    };
    const css: string[] = [];
    for (const font of data.fonts ?? []) {
      css.push(
        `@font-face{font-family:${JSON.stringify(this.namePrefix + "-product-" + font.id)};src:${font.src.map((source: any) => `url(${JSON.stringify(resourceUrl(source.path))}) format(${JSON.stringify(source.format)})`).join(",")};font-weight:${font.weight ?? "normal"};font-style:${font.style ?? "normal"}}`,
      );
    }
    for (const [key, definition] of Object.entries(data.iconDefinitions ?? {}) as [string, any][]) {
      const safeKey = key.replace(/[^a-z0-9_-]/gi, "-");
      const selector = `.codicon-${safeKey}::before,.i-codicon-${safeKey}::before`;
      if (definition.fontCharacter) {
        const font =
          data.fonts?.find((item: any) => item.id === definition.fontId) ?? data.fonts?.[0];
        css.push(
          `${selector}{content:${cssContent(definition.fontCharacter)};font-family:${JSON.stringify(this.namePrefix + "-product-" + font?.id)}}`,
        );
      }
    }
    this.productIconStyle?.remove();
    this.productIconStyle = document.createElement("style");
    this.productIconStyle.textContent = css.join("\n");
    document.head.append(this.productIconStyle);
  }

  private resolveIconLanguageId(path: string): string | undefined {
    const contributed = this.getLanguageId(path);
    if (contributed) return contributed;
    const name = path.replaceAll("\\", "/").split("/").at(-1)!.toLowerCase();
    // Common VS Code language IDs for extensions not yet registered by a dedicated language extension.
    const builtinExtMap: Readonly<Record<string, string>> = {
      ".ts": "typescript",
      ".mts": "typescript",
      ".cts": "typescript",
      ".tsx": "typescriptreact",
      ".js": "javascript",
      ".mjs": "javascript",
      ".cjs": "javascript",
      ".jsx": "javascriptreact",
      ".vue": "vue",
      ".svelte": "svelte",
      ".astro": "astro",
      ".json": "json",
      ".jsonc": "jsonc",
      ".md": "markdown",
      ".mdx": "mdx",
      ".css": "css",
      ".scss": "scss",
      ".less": "less",
      ".html": "html",
      ".htm": "html",
      ".xml": "xml",
      ".svg": "xml",
      ".yaml": "yaml",
      ".yml": "yaml",
      ".toml": "toml",
      ".py": "python",
      ".rs": "rust",
      ".go": "go",
      ".sh": "shellscript",
      ".bash": "shellscript",
      ".zsh": "shellscript",
      ".sql": "sql",
      ".graphql": "graphql",
      ".gql": "graphql",
      ".c": "c",
      ".h": "c",
      ".cpp": "cpp",
      ".cc": "cpp",
      ".hpp": "cpp",
      ".java": "java",
      ".kt": "kotlin",
      ".swift": "swift",
      ".rb": "ruby",
      ".php": "php",
      ".lua": "lua",
      ".dart": "dart",
      ".zig": "zig",
      ".dockerfile": "dockerfile",
    };
    if (name === "dockerfile") return "dockerfile";
    if (name === "makefile") return "makefile";
    for (const [ext, langId] of Object.entries(builtinExtMap)) {
      if (name.endsWith(ext)) return langId;
    }
    const monacoLangs = monaco.languages.getLanguages();
    const byFilename = monacoLangs.find((lang) =>
      lang.filenames?.some((f) => f.toLowerCase() === name),
    );
    if (byFilename) return byFilename.id === "shell" ? "shellscript" : byFilename.id;
    const byExt = monacoLangs
      .flatMap((lang) => (lang.extensions ?? []).map((ext) => ({ id: lang.id, ext })))
      .filter(({ ext }) => name.endsWith(ext.toLowerCase()))
      .sort((a, b) => b.ext.length - a.ext.length)[0];
    if (byExt) return byExt.id === "shell" ? "shellscript" : byExt.id;
    return undefined;
  }

  private iconExtensionCache?: {
    readonly iconData: unknown;
    readonly themeKind: string;
    readonly extensions: Map<string, string>;
  };

  private getIconExtensionMap(): Map<string, string> {
    if (
      this.iconExtensionCache &&
      this.iconExtensionCache.iconData === this.iconData &&
      this.iconExtensionCache.themeKind === this.themeKind
    ) {
      return this.iconExtensionCache.extensions;
    }
    const extensions = new Map<string, string>();
    const base = this.iconData?.fileExtensions;
    if (base) {
      for (const [ext, iconKey] of Object.entries(base)) {
        if (typeof iconKey === "string") extensions.set(ext, iconKey);
      }
    }
    if (this.themeKind === "light" && this.iconData?.light?.fileExtensions) {
      for (const [ext, iconKey] of Object.entries(this.iconData.light.fileExtensions)) {
        if (typeof iconKey === "string") extensions.set(ext, iconKey);
      }
    }
    this.iconExtensionCache = { iconData: this.iconData, themeKind: this.themeKind, extensions };
    return extensions;
  }

  getFileIconClass(
    path: string,
    options: {
      folder?: boolean;
      expanded?: boolean;
      root?: boolean;
      isDir?: boolean;
      isExpanded?: boolean;
    } = {},
  ): string | undefined {
    if (!this.iconData) return undefined;
    const isFolder = options.folder ?? options.isDir ?? false;
    const isExpanded = options.expanded ?? options.isExpanded ?? false;
    const light = this.themeKind === "light" ? this.iconData.light : undefined;
    const lookup = (field: string, name: string) =>
      light?.[field]?.[name] ?? this.iconData[field]?.[name];
    const lastSep = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
    const name = (lastSep === -1 ? path : path.slice(lastSep + 1)).toLowerCase();
    let key: string | undefined;
    if (isFolder) {
      const folder = light?.folder ?? this.iconData.folder;
      const folderExpanded = light?.folderExpanded ?? this.iconData.folderExpanded;
      if (options.root) {
        const rootFolder = light?.rootFolder ?? this.iconData.rootFolder;
        const rootFolderExpanded = light?.rootFolderExpanded ?? this.iconData.rootFolderExpanded;
        key =
          (isExpanded ? lookup("rootFolderNamesExpanded", name) : undefined) ??
          lookup("rootFolderNames", name) ??
          (isExpanded ? (rootFolderExpanded ?? folderExpanded) : undefined) ??
          rootFolder ??
          folder;
      } else {
        key =
          (isExpanded ? lookup("folderNamesExpanded", name) : undefined) ??
          lookup("folderNames", name) ??
          (isExpanded ? folderExpanded : undefined) ??
          folder;
      }
    } else {
      key = lookup("fileNames", name);
      if (!key) {
        const extMap = this.getIconExtensionMap();
        for (let dot = name.indexOf("."); dot !== -1; dot = name.indexOf(".", dot + 1)) {
          const found = extMap.get(name.slice(dot + 1));
          if (found) {
            key = found;
            break;
          }
        }
      }
      key ??=
        lookup("languageIds", this.resolveIconLanguageId(path) ?? "") ??
        light?.file ??
        this.iconData.file;
    }
    return key ? this.iconClassPrefix + key.replace(/[^a-z0-9_-]/gi, "-") : undefined;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const subscription of this.subscriptions.splice(0)) subscription.dispose();
    this.registry?.dispose();
    clearSemanticTokenScopes(this);
    this.iconStyle?.remove();
    this.contributedIconStyle?.remove();
    this.productIconStyle?.remove();
    if (this.jsonSchemas.length) {
      monaco.languages.json?.jsonDefaults?.setDiagnosticsOptions({ validate: true, schemas: [] });
    }
    if (this.customCssData.length) {
      (monaco.languages as any).css?.cssDefaults?.setOptions?.({
        data: { useDefaultDataProvider: true, dataProviders: {} },
      });
    }
    for (const [name, value] of this.cssValues)
      if (this.root?.style.getPropertyValue(name) === value) this.root.style.removeProperty(name);
    if (activeContributions.value === this) activeContributions.value = undefined;
  }
}

export async function createExtensionContributions(
  snapshots: readonly ExtensionContributionSnapshot[],
  options: {
    theme?: string;
    themeKind?: "dark" | "light";
    iconTheme?: string;
    colorTarget?: HTMLElement;
    getMaxTokenizationLineLength?: (languageId: string) => number | undefined;
  } = {},
): Promise<ExtensionContributions> {
  const adapter = new ExtensionContributions(options);
  try {
    await adapter.load(snapshots, options);
    return adapter;
  } catch (error) {
    adapter.dispose();
    throw error;
  }
}

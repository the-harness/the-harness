import { open, readdir, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  localizeManifestLabel,
  readExtensionManifest,
  readManifestLabels,
  type ExtensionManifest,
} from "@harness/vscode-ext-host";
import { gt, valid } from "semver";
import type {
  VscodeCatalogEntry,
  VscodeExtensionContributions,
  VscodeExtensionDetails,
} from "./types.ts";

const MAX_ICON_BYTES = 256 * 1024;
const MAX_DOC_BYTES = 256 * 1024;

const ICON_MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

export function expandDirectoryPath(input: string, home = homedir()): string {
  const trimmed = input.trim();
  if (trimmed === "~") return home;
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return resolve(home, trimmed.slice(2));
  }
  return resolve(trimmed);
}

export function normalizeDirectories(directories: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const dir of directories) {
    const trimmed = dir.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

export function defaultVscodeExtensionDirs(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): readonly string[] {
  const candidates: string[] = [];
  if (env["HARNESS_VSCODE_BUILTINS_DIR"]) candidates.push(env["HARNESS_VSCODE_BUILTINS_DIR"]);
  if (env["HARNESS_VSCODE_EXTENSIONS_DIR"]) candidates.push(env["HARNESS_VSCODE_EXTENSIONS_DIR"]);

  if (platform === "darwin") {
    candidates.push(
      "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions",
      join(home, "Applications", "Visual Studio Code.app", "Contents", "Resources", "app", "extensions"),
      join(home, ".vscode", "extensions"),
    );
  } else if (platform === "win32") {
    const localAppData = env["LOCALAPPDATA"] ?? join(home, "AppData", "Local");
    const programFiles = env["ProgramFiles"] ?? "C:\\Program Files";
    candidates.push(
      join(localAppData, "Programs", "Microsoft VS Code", "resources", "app", "extensions"),
      join(programFiles, "Microsoft VS Code", "resources", "app", "extensions"),
      join(home, ".vscode", "extensions"),
    );
  } else {
    candidates.push(
      "/usr/share/code/resources/app/extensions",
      "/opt/visual-studio-code/resources/app/extensions",
      join(home, ".vscode", "extensions"),
    );
  }

  return normalizeDirectories(candidates);
}

export function isBuiltinVscodeExtensionDir(
  dir: string,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): boolean {
  const expanded = expandDirectoryPath(dir, home);
  const envBuiltins = env["HARNESS_VSCODE_BUILTINS_DIR"];
  if (envBuiltins && expandDirectoryPath(envBuiltins, home) === expanded) {
    return true;
  }
  const normalized = expanded.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  return normalized.endsWith("/resources/app/extensions");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function isVscodeExtensionManifest(manifest: ExtensionManifest): boolean {
  const pkg = manifest.packageJSON;
  if (!pkg) return false;
  if (typeof pkg.name !== "string" || typeof pkg.publisher !== "string") return false;
  return isPlainObject(pkg.engines) && typeof pkg.engines.vscode === "string";
}

function readStringArray(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function localizeText(value: unknown, labels: Record<string, unknown>): string | undefined {
  if (typeof value === "string") {
    const localized = localizeManifestLabel(value, labels).trim();
    return localized || undefined;
  }
  if (isPlainObject(value) && typeof value.value === "string") {
    const localized = localizeManifestLabel(value.value, labels).trim();
    return localized || undefined;
  }
  return undefined;
}

function readRepositoryUrl(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed || undefined;
  }
  if (isPlainObject(value) && typeof value.url === "string") {
    const trimmed = value.url.trim();
    return trimmed || undefined;
  }
  return undefined;
}

export async function readVscodeExtensionIcon(
  extensionPath: string,
  iconRelPath: unknown,
): Promise<string | undefined> {
  if (typeof iconRelPath !== "string") return undefined;
  const trimmed = iconRelPath.trim();
  if (!trimmed) return undefined;
  const mime = ICON_MIME_BY_EXT[extname(trimmed).toLowerCase()];
  if (!mime) return undefined;

  try {
    const root = await realpath(extensionPath);
    const candidate = resolve(root, trimmed);
    const candidateRel = relative(root, candidate);
    if (
      !candidateRel ||
      candidateRel === ".." ||
      candidateRel.startsWith(`..${sep}`) ||
      isAbsolute(candidateRel)
    ) {
      return undefined;
    }
    const resolved = await realpath(candidate);
    const resolvedRel = relative(root, resolved);
    if (
      !resolvedRel ||
      resolvedRel === ".." ||
      resolvedRel.startsWith(`..${sep}`) ||
      isAbsolute(resolvedRel)
    ) {
      return undefined;
    }
    const info = await stat(resolved);
    if (!info.isFile() || info.size === 0 || info.size > MAX_ICON_BYTES) {
      return undefined;
    }
    const bytes = await readFile(resolved);
    return `data:${mime};base64,${bytes.toString("base64")}`;
  } catch {
    return undefined;
  }
}

async function readExtensionDocFile(
  extensionPath: string,
  targetLowerName: string,
): Promise<string | undefined> {
  try {
    const entries = await readdir(extensionPath, { withFileTypes: true });
    const match = entries.find((entry) => entry.name.toLowerCase() === targetLowerName);
    if (!match) return undefined;
    const filePath = join(extensionPath, match.name);
    const info = await stat(filePath);
    if (!info.isFile() || info.size === 0) return undefined;
    if (info.size <= MAX_DOC_BYTES) {
      return await readFile(filePath, "utf8");
    }
    const handle = await open(filePath, "r");
    try {
      const buffer = Buffer.alloc(MAX_DOC_BYTES);
      const { bytesRead } = await handle.read(buffer, 0, MAX_DOC_BYTES, 0);
      return buffer.subarray(0, bytesRead).toString("utf8");
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}

function readExtensionContributions(
  rawContributes: unknown,
  labels: Record<string, unknown>,
): VscodeExtensionContributions {
  const contributes = isPlainObject(rawContributes) ? rawContributes : {};

  const commands: { command: string; title: string; category?: string }[] = [];
  if (Array.isArray(contributes.commands)) {
    for (const item of contributes.commands) {
      if (!isPlainObject(item) || typeof item.command !== "string" || !item.command.trim()) {
        continue;
      }
      const title = localizeText(item.title, labels);
      if (!title) continue;
      const category = localizeText(item.category, labels);
      commands.push({
        command: item.command,
        title,
        ...(category !== undefined ? { category } : {}),
      });
    }
  }

  const settings: { key: string; type?: string; description?: string; default?: string }[] = [];
  const configSections = Array.isArray(contributes.configuration)
    ? contributes.configuration
    : isPlainObject(contributes.configuration)
      ? [contributes.configuration]
      : [];
  for (const section of configSections) {
    if (!isPlainObject(section) || !isPlainObject(section.properties)) continue;
    for (const [key, prop] of Object.entries(section.properties)) {
      if (!isPlainObject(prop)) continue;
      const type =
        typeof prop.type === "string"
          ? prop.type
          : Array.isArray(prop.type)
            ? prop.type.filter((item): item is string => typeof item === "string").join(" | ") ||
              undefined
            : undefined;
      const description =
        localizeText(prop.description, labels) ?? localizeText(prop.markdownDescription, labels);
      let defaultValue: string | undefined;
      if (Object.hasOwn(prop, "default") && prop.default !== undefined) {
        defaultValue =
          typeof prop.default === "string" ? prop.default : JSON.stringify(prop.default);
      }
      settings.push({
        key,
        ...(type !== undefined ? { type } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(defaultValue !== undefined ? { default: defaultValue } : {}),
      });
    }
  }

  const views: { container: string; id: string; name: string }[] = [];
  if (isPlainObject(contributes.views)) {
    for (const [container, list] of Object.entries(contributes.views)) {
      if (!Array.isArray(list)) continue;
      for (const view of list) {
        if (!isPlainObject(view) || typeof view.id !== "string" || !view.id.trim()) continue;
        const name = localizeText(view.name, labels);
        if (!name) continue;
        views.push({ container, id: view.id, name });
      }
    }
  }

  const languages: {
    id: string;
    aliases?: readonly string[];
    extensions?: readonly string[];
  }[] = [];
  if (Array.isArray(contributes.languages)) {
    for (const lang of contributes.languages) {
      if (!isPlainObject(lang) || typeof lang.id !== "string" || !lang.id.trim()) continue;
      const aliases = readStringArray(lang.aliases);
      const extensions = readStringArray(lang.extensions);
      languages.push({
        id: lang.id,
        ...(aliases.length ? { aliases } : {}),
        ...(extensions.length ? { extensions } : {}),
      });
    }
  }

  const themes: { label: string; uiTheme?: string }[] = [];
  if (Array.isArray(contributes.themes)) {
    for (const theme of contributes.themes) {
      if (!isPlainObject(theme)) continue;
      const label = localizeText(theme.label ?? theme.id, labels);
      if (!label) continue;
      const uiTheme = typeof theme.uiTheme === "string" ? theme.uiTheme : undefined;
      themes.push({
        label,
        ...(uiTheme !== undefined ? { uiTheme } : {}),
      });
    }
  }

  const keybindings: { command: string; key?: string; mac?: string; when?: string }[] = [];
  if (Array.isArray(contributes.keybindings)) {
    for (const kb of contributes.keybindings) {
      if (!isPlainObject(kb) || typeof kb.command !== "string" || !kb.command.trim()) continue;
      const key = typeof kb.key === "string" ? kb.key : undefined;
      const mac = typeof kb.mac === "string" ? kb.mac : undefined;
      const when = typeof kb.when === "string" ? kb.when : undefined;
      keybindings.push({
        command: kb.command,
        ...(key !== undefined ? { key } : {}),
        ...(mac !== undefined ? { mac } : {}),
        ...(when !== undefined ? { when } : {}),
      });
    }
  }

  return { commands, settings, views, languages, themes, keybindings };
}

export async function readVscodeExtensionMetadata(
  manifest: ExtensionManifest,
): Promise<{
  readonly displayName: string;
  readonly description?: string;
  readonly iconUrl?: string;
  readonly categories: readonly string[];
  readonly extensionDependencies: readonly string[];
  readonly extensionPack: readonly string[];
}> {
  const pkg = manifest.packageJSON ?? {};
  const rawDisplayName = typeof pkg.displayName === "string" ? pkg.displayName : manifest.name;
  const rawDescription = typeof pkg.description === "string" ? pkg.description : undefined;
  const needsNls =
    /^%(.+)%$/.test(rawDisplayName) ||
    (rawDescription !== undefined && /^%(.+)%$/.test(rawDescription));
  const [labels, iconUrl] = await Promise.all([
    needsNls ? readManifestLabels(manifest.extensionPath).catch(() => ({})) : Promise.resolve({}),
    readVscodeExtensionIcon(manifest.extensionPath, pkg.icon),
  ]);
  const displayName = localizeManifestLabel(rawDisplayName, labels) || manifest.name;
  const description = rawDescription ? localizeManifestLabel(rawDescription, labels) : undefined;
  return {
    displayName,
    description,
    iconUrl,
    categories: readStringArray(pkg.categories),
    extensionDependencies: manifest.extensionDependencies ?? [],
    extensionPack: readStringArray(pkg.extensionPack),
  };
}

export async function readVscodeExtensionDetails(
  manifest: ExtensionManifest,
  isBuiltin: boolean,
): Promise<VscodeExtensionDetails> {
  const pkg = manifest.packageJSON ?? {};
  const [labels, iconUrl, readme, changelog] = await Promise.all([
    readManifestLabels(manifest.extensionPath).catch(() => ({})),
    readVscodeExtensionIcon(manifest.extensionPath, pkg.icon),
    readExtensionDocFile(manifest.extensionPath, "readme.md"),
    readExtensionDocFile(manifest.extensionPath, "changelog.md"),
  ]);
  const rawDisplayName = typeof pkg.displayName === "string" ? pkg.displayName : manifest.name;
  const rawDescription = typeof pkg.description === "string" ? pkg.description : undefined;
  const displayName = localizeManifestLabel(rawDisplayName, labels) || manifest.name;
  const description = rawDescription ? localizeManifestLabel(rawDescription, labels) : undefined;
  const license = typeof pkg.license === "string" && pkg.license.trim() ? pkg.license.trim() : undefined;
  const repository = readRepositoryUrl(pkg.repository);
  const homepage =
    typeof pkg.homepage === "string" && pkg.homepage.trim() ? pkg.homepage.trim() : undefined;

  return {
    id: manifest.id,
    displayName,
    description,
    version: manifest.version,
    publisher: manifest.publisher,
    iconUrl,
    path: manifest.extensionPath,
    isBuiltin,
    categories: readStringArray(pkg.categories),
    license,
    repository,
    homepage,
    readme,
    changelog,
    extensionDependencies: manifest.extensionDependencies ?? [],
    extensionPack: readStringArray(pkg.extensionPack),
    contributions: readExtensionContributions(pkg.contributes, labels),
  };
}

async function readObsoleteEntries(dir: string): Promise<ReadonlySet<string>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(dir, ".obsolete"), "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return new Set();
    return new Set(
      Object.entries(parsed as Record<string, unknown>)
        .filter(([, value]) => Boolean(value))
        .map(([key]) => key),
    );
  } catch {
    return new Set();
  }
}

function shouldReplaceEntry(existing: VscodeCatalogEntry, candidate: VscodeCatalogEntry): boolean {
  const existingSemver = valid(existing.version);
  const candidateSemver = valid(candidate.version);
  if (existingSemver && candidateSemver) {
    if (gt(candidateSemver, existingSemver)) return true;
    if (gt(existingSemver, candidateSemver)) return false;
  }
  // When versions are equal or non-semver, later configured directories (e.g. ~/.vscode/extensions) override earlier ones.
  return true;
}

export interface VscodeCatalogGrammarMeta {
  readonly grammarLanguages: readonly string[];
  readonly grammarScopes: readonly string[];
  readonly embeddedLanguages: readonly string[];
  readonly embeddedScopes: readonly string[];
  readonly hasTypescriptServerPlugins: boolean;
}

export interface ScannedVscodeCatalog {
  readonly entries: readonly VscodeCatalogEntry[];
  readonly grammarMeta: ReadonlyMap<string, VscodeCatalogGrammarMeta>;
}

function readCatalogGrammarMeta(pkg: Record<string, unknown>): VscodeCatalogGrammarMeta {
  const contributes = isPlainObject(pkg.contributes) ? pkg.contributes : {};
  const grammarLanguages = new Set<string>();
  const grammarScopes = new Set<string>();
  const embeddedLanguages = new Set<string>();
  const embeddedScopes = new Set<string>();

  if (Array.isArray(contributes.grammars)) {
    for (const grammar of contributes.grammars) {
      if (!isPlainObject(grammar)) continue;
      if (typeof grammar.language === "string" && grammar.language.trim()) {
        grammarLanguages.add(grammar.language.trim());
      }
      if (typeof grammar.scopeName === "string" && grammar.scopeName.trim()) {
        grammarScopes.add(grammar.scopeName.trim());
      }
      if (isPlainObject(grammar.embeddedLanguages)) {
        for (const [scope, lang] of Object.entries(grammar.embeddedLanguages)) {
          if (scope.trim()) embeddedScopes.add(scope.trim());
          if (typeof lang === "string" && lang.trim()) embeddedLanguages.add(lang.trim());
        }
      }
    }
  }

  const hasTypescriptServerPlugins =
    Array.isArray(contributes.typescriptServerPlugins) &&
    contributes.typescriptServerPlugins.length > 0;

  return {
    grammarLanguages: [...grammarLanguages],
    grammarScopes: [...grammarScopes],
    embeddedLanguages: [...embeddedLanguages],
    embeddedScopes: [...embeddedScopes],
    hasTypescriptServerPlugins,
  };
}

export async function scanVscodeExtensionCatalogWithMeta(
  directories: readonly string[],
): Promise<ScannedVscodeCatalog> {
  const byId = new Map<string, VscodeCatalogEntry>();
  const grammarMeta = new Map<string, VscodeCatalogGrammarMeta>();

  for (const rawDir of directories) {
    const dir = expandDirectoryPath(rawDir);
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    const obsolete = await readObsoleteEntries(dir);
    const isBuiltin = isBuiltinVscodeExtensionDir(dir);

    const candidates = entries.filter(
      (entry) =>
        (entry.isDirectory() || entry.isSymbolicLink()) &&
        !entry.name.startsWith(".") &&
        entry.name !== "node_modules" &&
        !obsolete.has(entry.name),
    );

    const items = await Promise.all(
      candidates.map(
        async (
          entry,
        ): Promise<{ item: VscodeCatalogEntry; meta: VscodeCatalogGrammarMeta } | undefined> => {
          const extensionPath = join(dir, entry.name);
          const manifest = await readExtensionManifest(extensionPath);
          if (!manifest || !isVscodeExtensionManifest(manifest)) return undefined;
          const meta = await readVscodeExtensionMetadata(manifest);
          return {
            item: {
              id: manifest.id,
              displayName: meta.displayName,
              description: meta.description,
              version: manifest.version,
              publisher: manifest.publisher,
              iconUrl: meta.iconUrl,
              path: manifest.extensionPath,
              sourceDir: dir,
              isBuiltin,
              categories: meta.categories,
              extensionDependencies: meta.extensionDependencies,
              extensionPack: meta.extensionPack,
            },
            meta: readCatalogGrammarMeta(manifest.packageJSON ?? {}),
          };
        },
      ),
    );

    for (const scanned of items) {
      if (!scanned) continue;
      const key = scanned.item.id.toLowerCase();
      const existing = byId.get(key);
      if (!existing || shouldReplaceEntry(existing, scanned.item)) {
        byId.set(key, scanned.item);
        grammarMeta.set(key, scanned.meta);
      }
    }
  }

  const sorted = [...byId.values()].sort((a, b) => {
    const byName = a.displayName.localeCompare(b.displayName, undefined, { sensitivity: "base" });
    return byName !== 0 ? byName : a.id.localeCompare(b.id, undefined, { sensitivity: "base" });
  });
  return { entries: sorted, grammarMeta };
}

export async function scanVscodeExtensionCatalog(
  directories: readonly string[],
): Promise<readonly VscodeCatalogEntry[]> {
  return (await scanVscodeExtensionCatalogWithMeta(directories)).entries;
}

const TS_LANGUAGE_FEATURES_ID = "vscode.typescript-language-features";

// Resolves transitive extensionDependencies (required, topological order), built-in embedded grammars / TS plugin host, and extensionPack members (best-effort) per VS Code semantics.
export function resolveVscodeInstallPlan(
  targetId: string,
  catalog: ReadonlyMap<string, VscodeCatalogEntry>,
  isAlreadyLoaded: (extensionId: string) => boolean,
  grammarMeta?: ReadonlyMap<string, VscodeCatalogGrammarMeta>,
): readonly VscodeCatalogEntry[] {
  const root = catalog.get(targetId.toLowerCase());
  if (!root) {
    throw new Error(`VS Code extension "${targetId}" was not found in configured directories.`);
  }

  const builtinByLanguage = new Map<string, VscodeCatalogEntry[]>();
  const builtinByScope = new Map<string, VscodeCatalogEntry[]>();
  if (grammarMeta) {
    for (const [key, entry] of catalog) {
      if (!entry.isBuiltin) continue;
      const meta = grammarMeta.get(key);
      if (!meta) continue;
      for (const lang of meta.grammarLanguages) {
        let list = builtinByLanguage.get(lang);
        if (!list) {
          list = [];
          builtinByLanguage.set(lang, list);
        }
        list.push(entry);
      }
      for (const scope of meta.grammarScopes) {
        let list = builtinByScope.get(scope);
        if (!list) {
          list = [];
          builtinByScope.set(scope, list);
        }
        list.push(entry);
      }
    }
  }

  const ordered: VscodeCatalogEntry[] = [];
  const emitted = new Set<string>();
  const visiting = new Set<string>();

  const visit = (entry: VscodeCatalogEntry, includeEmbeddedGrammars: boolean): void => {
    const key = entry.id.toLowerCase();
    if (emitted.has(key) || visiting.has(key)) return;
    visiting.add(key);

    for (const depId of entry.extensionDependencies) {
      const depKey = depId.toLowerCase();
      if (depKey === key) continue;
      const depEntry = catalog.get(depKey);
      if (!depEntry) {
        if (isAlreadyLoaded(depId)) continue;
        throw new Error(
          `Cannot install "${entry.displayName}" (${entry.id}): missing required dependency "${depId}".`,
        );
      }
      visit(depEntry, true);
    }

    const meta = grammarMeta?.get(key);
    if (includeEmbeddedGrammars && meta) {
      for (const lang of meta.embeddedLanguages) {
        for (const provider of builtinByLanguage.get(lang) ?? []) {
          if (provider.id.toLowerCase() !== key) visit(provider, false);
        }
      }
      for (const scope of meta.embeddedScopes) {
        for (const provider of builtinByScope.get(scope) ?? []) {
          if (provider.id.toLowerCase() !== key) visit(provider, false);
        }
      }
    }

    if ((meta?.hasTypescriptServerPlugins || key === "vue.volar") && key !== TS_LANGUAGE_FEATURES_ID) {
      const tsHost = catalog.get(TS_LANGUAGE_FEATURES_ID);
      if (tsHost) visit(tsHost, true);
    }

    visiting.delete(key);
    emitted.add(key);
    ordered.push(entry);

    for (const packMemberId of entry.extensionPack) {
      const memberEntry = catalog.get(packMemberId.toLowerCase());
      if (memberEntry) visit(memberEntry, true);
    }
  };

  visit(root, true);
  return ordered;
}

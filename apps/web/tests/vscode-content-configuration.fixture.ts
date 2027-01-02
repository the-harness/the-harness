import * as monaco from "monaco-editor";
import { StandaloneServices } from "monaco-editor/esm/vs/editor/standalone/browser/standaloneServices.js";
import { IConfigurationService } from "monaco-editor/esm/vs/platform/configuration/common/configuration.js";
import { ILanguageFeaturesService } from "monaco-editor/esm/vs/editor/common/services/languageFeatures.js";
import { createApp, effectScope, h, nextTick, reactive, ref } from "vue";
import { FsService, OsFsPath } from "@harness/fs";
import type { HarnessId } from "@harness/harness-identity/types";
import { runInInjectionContext } from "../../../packages/di/src/instantiation.ts";
import { Scope } from "@harness/di";
import { provideScope } from "@harness/ui-di";
import { UiConfigService } from "@harness/config/ui";
import { UiStorageService } from "@harness/ui-storage";
import { UiEditorService, FileEditorTabDescriptor, FileEditorView } from "@harness/ui-editor";
import { createMockFsService } from "./fs-fixture-helper.ts";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { UiNotificationService } from "@harness/ui-notifications";
import { TabContext, UiTabsService } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import { workbenchServices } from "./workbench.fixture.ts";
import { ClientContributions } from "../../../packages/vscode-ext-host/src/client-contributions.ts";
import { VscodeConfigService } from "@harness/vscode-config";
import type { ExtensionContributionSnapshot } from "@harness/vscode-contributions";

let cleanup: (() => void) | undefined;
let config: VscodeConfigService;
let files: UiEditorService;
let current: monaco.editor.IStandaloneCodeEditor | undefined;
let changeSnapshots: ((snapshots: ExtensionContributionSnapshot[]) => Promise<void>) | undefined;
let activePath: OsFsPath | undefined;
let failSave = false;
const saved = new Map<string, string>();
let unmount: (() => void) | undefined;

export async function startContentConfiguration(snapshots: ExtensionContributionSnapshot[]) {
  cleanup?.();
  const scope = effectScope();
  const services = new Map<unknown, unknown>();
  const resolver = {
    get<T>(id: abstract new (...args: any[]) => T): T {
      if (!services.has(id))
        throw new Error(`Missing content configuration dependency: ${id.name}`);
      return services.get(id) as T;
    },
  };
  const rootOsPath = OsFsPath.create({
    harnessId: "local" as HarnessId,
    path: "/fixture",
  });
  services.set(
    FsService,
    createMockFsService("/fixture", {
      async readFile(path: string) {
        const content = saved.get(path) ?? "";
        return { content, size: content.length, mtimeMs: 1 };
      },
      async writeFile(path: string, content: string) {
        if (failSave) throw new Error("Read-only fixture");
        saved.set(path, content);
        return { mtimeMs: 2, size: content.length };
      },
    }),
  );
  services.set(UiStorageService, { scope: () => ({ use: () => reactive({ values: {} }) }) });
  services.set(UiWorkspaceManagerService, {
    activeRoots: ref([rootOsPath]),
    onFileChange: () => () => {},
    getRoot: () => ({ refreshDir() {} }),
  });
  const workbenchScope = Scope.createRoot();
  workbenchScope.provideAll([UiStorageService, UiTabsService, UiThemeService, ...workbenchServices]);
  services.set(UiTabsService, workbenchScope.get(UiTabsService));
  services.set(UiThemeService, workbenchScope.get(UiThemeService));
  services.set(UiNotificationService, {
    notify(message: string) {
      throw new Error(message);
    },
  });
  let contributions: ClientContributions | undefined;
  scope.run(() =>
    runInInjectionContext(resolver, () => {
      const uiConfig = new UiConfigService();
      services.set(UiConfigService, uiConfig);
      config = new VscodeConfigService();
      config.useDefaults({ "editor.tabSize": 3 });
      files = new UiEditorService();
      services.set(UiEditorService, files);
      files.registerLanguageResolver((path, firstLine) =>
        contributions?.active.value?.getLanguageId(path, firstLine),
      );
      files.registerEditorHook((_path, editor) => {
        current = editor as monaco.editor.IStandaloneCodeEditor;
        return () => {
          current = undefined;
        };
      });
    }),
  );
  contributions = scope.run(
    () =>
      new ClientContributions(
        config,
        resolver.get(UiThemeService),
        resolver.get(UiNotificationService),
        async () => snapshots,
      ),
  )!;
  changeSnapshots = async (next) => {
    snapshots = next;
    await contributions.refresh();
    files.refreshLanguages();
    await nextTick();
  };
  await changeSnapshots(snapshots);
  cleanup = () => {
    unmount?.();
    unmount = undefined;
    contributions.dispose();
    scope.stop();
    workbenchScope.dispose();
    saved.clear();
    changeSnapshots = undefined;
    activePath = undefined;
    failSave = false;
  };
  return resolver;
}

let resolver: Awaited<ReturnType<typeof startContentConfiguration>>;
export async function loadContentConfiguration(snapshots: ExtensionContributionSnapshot[]) {
  resolver = await startContentConfiguration(snapshots);
}

export async function openContentFile(path: string, content = "") {
  if (unmount) await new Promise((resolve) => setTimeout(resolve, 60));
  unmount?.();
  saved.set(path, content);
  const rootOsPath = OsFsPath.create({
    harnessId: "local" as HarnessId,
    path: "/fixture",
  });
  const doc = await files.openDocument(rootOsPath.join(path));
  activePath = doc.path as OsFsPath;
  const tabs = resolver.get(UiTabsService);
  const tab = tabs.open(
    FileEditorTabDescriptor.create({ documentId: doc.id, path: doc.path, name: doc.name }),
  );
  const tabContext = tab.scope.get(TabContext);
  const container = document.createElement("div");
  container.style.cssText = "height:240px;width:600px";
  document.body.appendChild(container);
  const app = createApp({
    setup() {
      provideScope({
        get(id: unknown) {
          if (id === TabContext) return tabContext;
          return resolver.get(id as never);
        },
      } as never);
      return () => h(FileEditorView);
    },
  });
  const mounted = new Promise<void>((resolve) => {
    const unregister = files.registerEditorHook(() => {
      unregister();
      resolve();
    });
  });
  app.mount(container);
  unmount = () => {
    app.unmount();
    tabs.close(tab.tabId);
    container.remove();
  };
  await mounted;
  await nextTick();
  return observeContentFile();
}

export function observeContentFile() {
  if (!current) throw new Error("Content editor is not mounted");
  const model = current.getModel()!;
  const options = current.getRawOptions();
  return {
    language: model.getLanguageId(),
    model: model.getOptions(),
    text: model.getValue(),
    eol: model.getEOL(),
    options: {
      wordWrap: options.wordWrap,
      autoIndent: options.autoIndent,
      quickSuggestions: current.getOption(monaco.editor.EditorOption.quickSuggestions),
      unicodeHighlight: current.getOption(monaco.editor.EditorOption.unicodeHighlighting),
      defaultColorDecorators: current.getOption(monaco.editor.EditorOption.defaultColorDecorators),
      wordBasedSuggestions: StandaloneServices.get(IConfigurationService).getValue(
        "editor.wordBasedSuggestions",
        { overrideIdentifier: model.getLanguageId() },
      ),
    },
    wrapping: current.getOption(monaco.editor.EditorOption.wrappingInfo),
    dirty: activePath ? files.isDirty(activePath) : undefined,
  };
}

export async function insertContentTab() {
  current!.setPosition({ lineNumber: 1, column: 1 });
  current!.trigger("keyboard", "tab", null);
  await nextTick();
  return observeContentFile();
}
export async function contentWordSuggestions(createOtherEditor = false) {
  const model = current!.getModel()!;
  const previous = model.getValue();
  model.setValue("uniqueContentWord\nuni");
  const container = document.createElement("div");
  const other = createOtherEditor
    ? monaco.editor.create(container, {
        value: "other",
        language: "go",
        wordBasedSuggestions: "matchingDocuments",
      })
    : undefined;
  const providers: (monaco.languages.CompletionItemProvider & { readonly _debugDisplayName: string })[] =
    StandaloneServices.get(ILanguageFeaturesService).completionProvider.all(model);
  const provider = providers.find(
    (provider) => provider._debugDisplayName === "wordbasedCompletions",
  );
  if (!provider) throw new Error("Monaco word-based completion provider is missing");
  try {
    const result = await provider.provideCompletionItems(
      model,
      { lineNumber: 2, column: 4 } as monaco.Position,
      { triggerKind: 0 },
      { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) },
    );
    const labels =
      result?.suggestions.map((item) =>
        typeof item.label === "string" ? item.label : item.label.label,
      ) ?? [];
    result?.dispose?.();
    return labels;
  } finally {
    other?.dispose();
    model.setValue(previous);
    await nextTick();
  }
}
export async function setContentConfiguration(key: string, value: unknown) {
  config.set(key, value);
  await nextTick();
  return observeContentFile();
}
const fixtureOsPath = (path: string) =>
  OsFsPath.create({ harnessId: "local" as HarnessId, path: "/fixture" }).join(path);

export async function switchContentLanguage(path: string, language: string) {
  files.getDocument(fixtureOsPath(path))!.language = language;
  await nextTick();
  return observeContentFile();
}
export async function saveContentFile(path: string) {
  await files.saveDocument(fixtureOsPath(path));
  await nextTick();
  return {
    ...observeContentFile(),
    saved: saved.get(path),
    document: files.getDocument(fixtureOsPath(path)),
  };
}
export async function failContentSave(path: string) {
  failSave = true;
  let error: string | undefined;
  try {
    await files.saveDocument(fixtureOsPath(path));
  } catch (reason) {
    error = String(reason);
  } finally {
    failSave = false;
  }
  return { ...observeContentFile(), saved: saved.get(path), error };
}
export async function replaceContentContributions(snapshots: ExtensionContributionSnapshot[]) {
  await changeSnapshots!(snapshots);
  return observeContentFile();
}
export async function closeContentConfiguration() {
  await new Promise((resolve) => setTimeout(resolve, 60));
  cleanup?.();
  cleanup = undefined;
}

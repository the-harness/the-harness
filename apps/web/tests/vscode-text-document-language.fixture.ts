import * as monaco from "monaco-editor";
import { createApp, effectScope, h, nextTick, ref } from "vue";
import { FsService, OsFsPath } from "@harness/fs";
import type { HarnessId } from "@harness/harness-identity/types";
import { Scope } from "@harness/di";
import { provideScope } from "@harness/ui-di";
import { UiEditorService, FileEditorTabDescriptor, FileEditorView } from "@harness/ui-editor";
import { createMockFsService } from "./fs-fixture-helper.ts";
import { UiConfigService } from "@harness/config/ui";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiStorageService } from "@harness/ui-storage";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { TabContext, UiTabsService } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import { workbenchServices } from "./workbench.fixture.ts";
import { VscodeLanguagesCompatService } from "@harness/vscode-languages-compat";
import { VscodeWorkspaceCompatService } from "@harness/vscode-workspace-compat";
import { runInInjectionContext } from "../../../packages/di/src/instantiation.ts";
import { WorkspaceExtensionHostClient } from "../../../packages/vscode-ext-host/src/client-session.ts";

let handle: ((id: string, method: string, args: unknown[]) => Promise<unknown>) | undefined;
let inspect: (() => Promise<{ language: string; version: number; text: string; dirty: boolean }>) | undefined;
let dispose: (() => void) | undefined;

export async function openLanguageFixture() {
  const root = "/language-fixture";
  const rootOsPath = OsFsPath.create({
    harnessId: "local" as HarnessId,
    path: root,
  });
  const scope = effectScope();
  const fsService = createMockFsService(root, {
    readFile: async () => ({ content: "saved\n", size: 6, mtimeMs: 1 }),
  });
  const services = new Map<unknown, unknown>([
    [FsService, fsService],
    [UiConfigService, { get: (_key: string, fallback: unknown) => fallback }],
    [
      UiNotificationService,
      {
        notify(message: string) {
          throw new Error(message);
        },
      },
    ],
    [
      UiWorkspaceManagerService,
      {
        activeRoots: ref([rootOsPath]),
        onFileChange: () => () => {},
        getRoot: () => ({ refreshDir() {} }),
      },
    ],
  ]);
  const workbenchScope = Scope.createRoot();
  workbenchScope.provideAll([UiStorageService, UiTabsService, UiThemeService, ...workbenchServices]);
  const tabs = workbenchScope.get(UiTabsService);
  services.set(UiTabsService, tabs);
  services.set(UiThemeService, workbenchScope.get(UiThemeService));
  const injector = {
    get<T>(id: abstract new (...args: never[]) => T): T {
      if (!services.has(id)) throw new Error(`Unexpected language fixture service: ${id.name}`);
      return services.get(id) as T;
    },
  };
  const { files, workspaceCompat, languages } = scope.run(() =>
    runInInjectionContext(injector, () => {
      const files = new UiEditorService();
      services.set(UiEditorService, files);
      const workspaceCompat = new VscodeWorkspaceCompatService();
      services.set(VscodeWorkspaceCompatService, workspaceCompat);
      return { files, workspaceCompat, languages: new VscodeLanguagesCompatService() };
    }),
  )!;
  const source = await files.openDocument(rootOsPath.join("sample.txt"));
  files.updateContent(source.path, "// working copy\n");
  let model: monaco.editor.ITextModel | undefined;
  const unhook = files.registerEditorHook((_path, editor) => {
    model = (editor as monaco.editor.IStandaloneCodeEditor).getModel() ?? undefined;
  });
  const tab = tabs.open(
    FileEditorTabDescriptor.create({ documentId: source.id, path: source.path, name: source.name }),
  );
  services.set(TabContext, tab.scope.get(TabContext));
  const container = document.createElement("div");
  container.style.cssText = "width:500px;height:200px";
  document.body.appendChild(container);
  const app = createApp({
    setup() {
      provideScope(injector as Scope);
      return () => h(FileEditorView);
    },
  });
  app.mount(container);
  const client = Object.assign(Object.create(WorkspaceExtensionHostClient.prototype), {
    foregroundState: ref(true),
    languages,
    workspaceCompat,
  }) as { handleMainCall(id: string, method: string, args: unknown[]): Promise<unknown> };
  handle = (id, method, args) => client.handleMainCall(id, method, args);
  inspect = async () => {
    files.refreshLanguages();
    await nextTick();
    const file = workspaceCompat.getTextDocument(source.path)!;
    return {
      language: model!.getLanguageId(),
      version: file.version,
      text: model!.getValue(),
      dirty: file.isDirty,
    };
  };
  dispose = () => {
    app.unmount();
    unhook();
    scope.stop();
    workbenchScope.dispose();
    container.remove();
  };
  await nextTick();
  return { root, document: workspaceCompat.getTextDocument(source.path)!.toJSON() };
}

export function dispatchLanguageChange(id: string, method: string, args: unknown[]) {
  if (!handle) throw new Error("Language fixture is unavailable");
  return handle(id, method, args);
}

export async function inspectLanguageFixture() {
  if (!inspect) throw new Error("Language fixture is unavailable");
  return inspect();
}

export function closeLanguageFixture() {
  dispose?.();
}

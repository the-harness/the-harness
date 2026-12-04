import * as monaco from "monaco-editor";
import { createApp, effectScope, h, nextTick, ref } from "vue";
import { createRootScope, type Scope } from "@harness/di";
import { provideScope } from "@harness/ui-di";
import { UiEditorService, FileEditorTabDescriptor, FileEditorView } from "@harness/ui-editor";
import { UiConfigService } from "@harness/ui-config";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiStorageService } from "@harness/ui-storage";
import { UiWorkspaceService } from "@harness/ui-workspace";
import { TabContext, UiTabsService, UiWorkbenchService } from "@harness/ui-workbench";
import { VscodeLanguagesCompatService } from "@harness/vscode-languages-compat";
import { VscodeWorkspaceCompatService } from "@harness/vscode-workspace-compat";
import { runInInjectionContext } from "../../../packages/di/src/instantiation.ts";
import { WorkspaceExtensionHostClient } from "../../../packages/vscode-ext-host/src/client-session.ts";

let handle: ((id: string, method: string, args: unknown[]) => Promise<unknown>) | undefined;
let inspect: (() => Promise<{ language: string; version: number; text: string; dirty: boolean }>) | undefined;
let dispose: (() => void) | undefined;

export async function openLanguageFixture() {
  const root = "/language-fixture";
  const path = `${root}/sample.txt`;
  const scope = effectScope();
  const services = new Map<unknown, unknown>([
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
      UiWorkspaceService,
      {
        activeRoots: ref([root]),
        onFileChange: () => () => {},
        getRoot: () => ({
          readFile: async () => ({
            content: "saved\n",
            size: 6,
            mtimeMs: 1,
            binary: false,
            tooLarge: false,
          }),
        }),
      },
    ],
  ]);
  const workbenchScope = createRootScope();
  workbenchScope.provideAll([UiStorageService, UiTabsService, UiWorkbenchService]);
  const tabs = workbenchScope.get(UiTabsService);
  services.set(UiTabsService, tabs);
  services.set(UiWorkbenchService, workbenchScope.get(UiWorkbenchService));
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
  const source = await files.openDocument(root, "sample.txt");
  files.updateContent(path, "// working copy\n");
  let model: monaco.editor.ITextModel | undefined;
  const unhook = files.registerEditorHook((_path, editor) => {
    model = (editor as monaco.editor.IStandaloneCodeEditor).getModel() ?? undefined;
  });
  const tab = tabs.open(new FileEditorTabDescriptor({ documentId: source.id, name: source.name }));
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
    const file = workspaceCompat.getTextDocument(path)!;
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
  return { root, document: workspaceCompat.getTextDocument(path)!.toJSON() };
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

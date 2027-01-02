import * as monaco from "monaco-editor";
import { createApp, effectScope, h, nextTick, ref } from "vue";
import { FsService, OsFsPath } from "@harness/fs";
import type { HarnessId } from "@harness/harness-identity/types";
import { Scope } from "@harness/di";
import { UiConfigService } from "@harness/config/ui";
import { provideScope } from "@harness/ui-di";
import { UiEditorService, FileEditorTabDescriptor, FileEditorView } from "@harness/ui-editor";
import { createMockFsService } from "./fs-fixture-helper.ts";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiStorageService } from "@harness/ui-storage";
import { TabContext, UiTabsService } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import { workbenchServices } from "./workbench.fixture.ts";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { VscodeWorkspaceCompatService } from "@harness/vscode-workspace-compat";
import { runInInjectionContext } from "../../../packages/di/src/instantiation.ts";
import { serializeDocumentChange } from "../../../packages/vscode-ext-host/src/main-thread/workspace.ts";

const initialText = "<div\r\n  class\r\n";
let fixture: Awaited<ReturnType<typeof mountEditor>>;

async function mountEditor(root: string) {
  const relativePath = "index.html";
  const rootOsPath = OsFsPath.create({
    harnessId: "local" as HarnessId,
    path: root,
  });
  const scope = effectScope();
  let saved = initialText;
  const fsService = createMockFsService(root, {
    async readFile() {
      return { content: saved, size: saved.length, mtimeMs: 1 };
    },
  });
  const services = new Map<unknown, unknown>([
    [FsService, fsService],
    [
      UiWorkspaceManagerService,
      {
        activeRoots: ref([rootOsPath]),
        onFileChange: () => () => {},
        getRoot: () => ({
          refreshDir() {},
        }),
      },
    ],
    [UiConfigService, { get: (_key: string, fallback: unknown) => fallback }],
    [
      UiNotificationService,
      {
        notify(message: string) {
          throw new Error(message);
        },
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
      if (!services.has(id)) throw new Error(`Missing editor fixture service ${id.name}`);
      return services.get(id) as T;
    },
  };
  const files = scope.run(() => runInInjectionContext(injector, () => new UiEditorService()))!;
  services.set(UiEditorService, files);
  const source = await files.openDocument(rootOsPath.join(relativePath));
  const tab = tabs.open(
    FileEditorTabDescriptor.create({ documentId: source.id, path: source.path, name: source.name }),
  );
  services.set(TabContext, tab.scope.get(TabContext));
  const container = document.createElement("div");
  container.style.cssText = "height:240px;width:600px";
  document.body.appendChild(container);
  const app = createApp({
    setup() {
      provideScope(injector as unknown as ReturnType<typeof Scope.createRoot>);
      return () => h(FileEditorView);
    },
  });
  const mounted = new Promise<monaco.editor.IStandaloneCodeEditor>((resolve) => {
    const unregister = files.registerEditorHook((_path, editor) => {
      unregister();
      resolve(editor as monaco.editor.IStandaloneCodeEditor);
    });
  });
  app.mount(container);
  const workspace = scope.run(() =>
    runInInjectionContext(injector, () => new VscodeWorkspaceCompatService()),
  )!;
  const editor = await mounted;
  editor.updateOptions({ occurrencesHighlight: "off" });
  editor.focus();
  editor.setPosition({ lineNumber: 2, column: 8 });
  return {
    document: workspace.getTextDocument(source.path)!,
    workspace,
    editor,
    async reload(text: string) {
      saved = text;
      await files.reloadDocument(source.path);
      await nextTick();
    },
    close() {
      app.unmount();
      container.remove();
      scope.stop();
      workbenchScope.dispose();
    },
  };
}

export async function openDocumentChangeFixture(
  root: string,
  emit: (payload: unknown) => Promise<unknown>,
) {
  fixture = await mountEditor(root);
  fixture.workspace.onDidChangeTextDocument((event) => void emit(serializeDocumentChange(event)));
  return fixture.document.toJSON();
}

export async function applyDocumentChangeEdits() {
  const { editor } = fixture;
  editor.pushUndoStop();
  editor.executeEdits("fixture", [
    { range: new monaco.Range(1, 2, 1, 5), text: "main" },
    { range: new monaco.Range(2, 3, 2, 3), text: "\t" },
  ]);
  editor.pushUndoStop();
  editor.trigger("fixture", "undo", null);
  editor.trigger("fixture", "redo", null);
  await nextTick();
}

export async function reloadDocumentChangeFixture(text: string) {
  await fixture.reload(text);
}

export function closeDocumentChangeFixture() {
  fixture.close();
}

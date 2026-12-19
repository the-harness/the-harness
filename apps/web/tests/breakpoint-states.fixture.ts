import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import { effectScope } from "vue";
import { runInInjectionContext } from "../../../packages/di/src/instantiation.ts";
import { OsFsPath, type FsPath } from "@harness/fs";
import type { HarnessId } from "@harness/harness-identity/types";
import { UiBreakpointsService } from "@harness/ui-breakpoints";
import { UiEditorService } from "@harness/ui-editor";
import "../src/style.css";

const path = "/breakpoint-presentation/demo.js";
const osPath = OsFsPath.create({ harnessId: "local" as HarnessId, path });
(self as unknown as { MonacoEnvironment: monaco.Environment }).MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
};
let editor: monaco.editor.IStandaloneCodeEditor;
let service: UiBreakpointsService;

async function initialize() {
  if (service) return;
  const model = monaco.editor.createModel(
    "const first = 1;\n  work(first);\nconst third = 3;\nconst fourth = 4;\n",
    "javascript",
    monaco.Uri.file(path),
  );
  editor = monaco.editor.create(document.querySelector<HTMLElement>("#editor")!, {
    model, theme: "vs-dark", fontSize: 16, lineHeight: 28, minimap: { enabled: false },
    automaticLayout: true, padding: { top: 16 },
  });
  let mount: ((path: FsPath, editor: monaco.editor.IStandaloneCodeEditor) => () => void) | undefined;
  class FixtureEditor {
    registerEditorHook(hook: typeof mount) { mount = hook; return () => {}; }
    getDocument() { return { path: osPath, displayPath: path }; }
  }
  const files = new FixtureEditor();
  service = effectScope().run(() => runInInjectionContext({
    get<T>(id: abstract new (...args: never[]) => T): T {
      if (id === UiEditorService) return files as T;
      throw new Error(`Unexpected fixture dependency: ${id.name}`);
    },
  }, () => new UiBreakpointsService()))!;
  service.setSupportedLanguages(["javascript"]);
  mount!(osPath, editor);
}

export async function show(kind: "normal" | "logpoint" | "column") {
  await initialize();
  service.remove(service.breakpoints.value.map((item) => item.id));
  if (kind === "normal") {
    document.documentElement.style.setProperty("--vscode-debugIcon-breakpointForeground", "#13c2ff");
    document.documentElement.style.setProperty("--vscode-debugIcon-breakpointDisabledForeground", "#b090ee");
    service.upsert([
      { id: "enabled", path: osPath, line: 2, column: 1, enabled: true },
      { id: "disabled", path: osPath, line: 4, column: 1, enabled: false },
    ]);
  } else service.upsert([{
    id: kind, path: osPath, line: 2, column: kind === "column" ? 8 : 1, enabled: true,
    ...(kind === "logpoint" ? { logMessage: "value={first}" } : {}),
  }]);
}

export function editBeforeBreakpoint() {
  editor.setPosition({ lineNumber: 2, column: 1 });
  editor.focus();
}

export function snapshot() {
  return service.breakpoints.value.map(({ id, line, column }) => ({ id, line, column }));
}

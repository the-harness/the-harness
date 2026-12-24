import * as monaco from "monaco-editor";
import { UiBreakpointsService } from "@harness/ui-breakpoints";
import { UiEditorService } from "@harness/ui-editor";
import { UiThemeService } from "@harness/ui-theme";
import { appScope } from "./app-scope.ts";
import { toAppOsPathSync } from "./app-workspace.fixture.ts";
export { configure, open, ready } from "./editor-recovery.fixture.ts";

export function reload(root: string, side = "modified") {
  void appScope()
    .get(UiEditorService)
    .reloadDocument(toAppOsPathSync(`${root}/${side === "original" ? "before" : "after"}.txt`));
}

export function state(root: string, side = "modified") {
  const path = toAppOsPathSync(`${root}/${side === "original" ? "before" : "after"}.txt`);
  const document = appScope().get(UiEditorService).getDocument(path);
  const diff = monaco.editor.getDiffEditors()[0];
  const editor = diff
    ? side === "original" ? diff.getOriginalEditor() : diff.getModifiedEditor()
    : monaco.editor.getEditors().find((editor) => editor.getModel()?.uri.path.endsWith("/after.txt"));
  return {
    loading: document?.loading,
    error: document?.error,
    binary: document?.binary,
    tooLarge: document?.tooLarge,
    content: document?.content,
    fontFamily: editor?.getOption(monaco.editor.EditorOption.fontFamily),
    lineHeight: editor?.getOption(monaco.editor.EditorOption.lineHeight),
    renderWhitespace: editor?.getOption(monaco.editor.EditorOption.renderWhitespace),
    focused: editor?.hasTextFocus(),
  };
}

export function breakpoint(root: string, line: number) {
  const breakpoints = appScope().get(UiBreakpointsService);
  breakpoints.setSupportedLanguages(["plaintext"]);
  breakpoints.upsert([
    {
      id: "editor-ux-breakpoint",
      path: toAppOsPathSync(`${root}/after.txt`),
      line,
      column: 1,
      enabled: true,
    },
  ]);
}

export function breakpointLines() {
  return appScope().get(UiBreakpointsService).breakpoints.value.map((value) => value.line);
}

export function lightTheme() {
  appScope().get(UiThemeService).setKind("light");
}

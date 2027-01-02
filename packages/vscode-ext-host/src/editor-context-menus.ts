import * as monaco from "monaco-editor";
import type { VscodeWorkspaceCompatService } from "@harness/vscode-workspace-compat";
import { effectScope, nextTick, ref, watch, watchEffect } from "vue";
import type { ExtensionHostClientService } from "./client.ts";

export function mountEditorContextMenus(
  extHost: ExtensionHostClientService,
  workspaceCompat: VscodeWorkspaceCompatService,
): void {
  watch(() => extHost.menuContributions, (contributions, _previous, onCleanup) => {
    if (!contributions.editorContext.length || typeof monaco.editor.getEditors !== "function") return;
    let disposed = false;
    const editors = new Set<() => void>();
    const byId = new Map(contributions.commands.map(command => [command.command, command]));
    const mount = (codeEditor: monaco.editor.ICodeEditor) => {
      const editor = codeEditor as monaco.editor.IStandaloneCodeEditor;
      if (typeof editor.addAction !== "function" || typeof editor.createContextKey !== "function") return;
      const scope = effectScope(true);
      const revision = ref(0);
      const refresh = () => revision.value++;
      const actions = contributions.editorContext.flatMap((item, index) => {
        const command = item.command && byId.get(item.command);
        if (!command) return [];
        const key = `harness.editorContext.${index}`;
        const enabled = editor.createContextKey(key, false);
        const action = editor.addAction({
          id: `ext.editorContext.${index}.${command.command}`,
          label: command.title,
          precondition: key,
          contextMenuGroupId: item.group ?? "navigation",
          contextMenuOrder: item.order,
          run: async () => {
            editor.focus();
            await nextTick();
            const model = editor.getModel();
            if (model) await extHost.executeCommand("__editor.executeCommand", command.command, workspaceCompat.documentUri(model).toJSON());
          },
        });
        return [{ item, enabled, action }];
      });
      const listeners = [
        editor.onDidChangeModel(refresh),
        editor.onDidChangeModelLanguage(refresh),
        editor.onDidChangeCursorSelection(refresh),
        editor.onDidFocusEditorText(refresh),
        editor.onDidBlurEditorText(refresh),
        editor.onDidFocusEditorWidget(refresh),
        editor.onDidBlurEditorWidget(refresh),
        workspaceCompat.onDidChangeModelDocumentUri(model => { if (model === editor.getModel()) refresh(); }),
      ];
      scope.run(() => watchEffect(() => {
        revision.value;
        const model = editor.getModel();
        const uri = model && workspaceCompat.documentUri(model);
        const filename = uri?.path.split("/").pop() ?? "";
        const dot = filename.lastIndexOf(".");
        const selections = editor.getSelections() ?? [];
        const context = {
          resource: uri?.toString(),
          resourceScheme: uri?.scheme,
          resourceFilename: filename,
          resourceExtname: dot > 0 ? filename.slice(dot) : "",
          resourcePath: uri?.scheme === "file" ? uri.fsPath : uri?.path,
          editorLangId: model?.getLanguageId(),
          editorHasSelection: selections.some(selection => !selection.isEmpty()),
          editorHasMultipleSelections: selections.length > 1,
          editorTextFocus: editor.hasTextFocus(),
          editorFocus: editor.hasWidgetFocus(),
        };
        for (const { item, enabled } of actions)
          enabled.set(!!model && extHost.evaluateWhen(item.when, context));
      }, { flush: "sync" }));
      const dispose = () => {
        if (!editors.delete(dispose)) return;
        scope.stop();
        for (const listener of listeners) listener.dispose();
        for (const { enabled, action } of actions) { enabled.reset(); action.dispose(); }
        closed.dispose();
      };
      const closed = editor.onDidDispose(dispose);
      editors.add(dispose);
    };
    for (const editor of monaco.editor.getEditors()) mount(editor);
    const created = monaco.editor.onDidCreateEditor(editor => {
      let retired = false;
      const closing = editor.onDidDispose(() => { retired = true; });
      // Monaco emits creation before the standalone editor's action services are initialized.
      queueMicrotask(() => { closing.dispose(); if (!disposed && !retired) mount(editor); });
    });
    onCleanup(() => {
      disposed = true;
      created.dispose();
      for (const dispose of editors) dispose();
    });
  }, { immediate: true });
}

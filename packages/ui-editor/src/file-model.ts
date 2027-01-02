import type { UiConfigService } from "@harness/config/ui";
import type { editor } from "monaco-editor";
import { effectScope, getCurrentScope, onScopeDispose, watch, watchEffect } from "reactivity";
import { EditorLanguageSettingsField, EditorOptionsField } from "./config.ts";
import type { EditorDocument } from "./types.ts";

export const fileEditorModel = Symbol("file editor model");

export type MonacoApi = Pick<typeof import("monaco-editor"), "editor" | "Uri">;

type UpdateContent = (content: string, event?: editor.IModelContentChangedEvent) => void;

// Monaco caches config-derived model options by language and URI; anonymous models miss that cache.
export function createFileEditorModelRegistry(config: UiConfigService) {
  const owner = getCurrentScope();
  const bindings = new Map<number, ReturnType<typeof createSharedFileEditorModel>>();
  const leases = new Map<number, number>();
  const pendingRelease = new Set<number>();
  onScopeDispose(() => {
    for (const binding of bindings.values()) binding.dispose();
    bindings.clear();
    leases.clear();
    pendingRelease.clear();
  });
  return {
    use(monaco: MonacoApi, doc: EditorDocument, updateContent: UpdateContent) {
      if (!owner?.active) throw new Error("File editor service is disposed");
      pendingRelease.delete(doc.id);
      const existing = bindings.get(doc.id);
      if (existing) return existing.model;
      const binding = owner.run(() =>
        createSharedFileEditorModel(monaco, doc, config, updateContent),
      )!;
      bindings.set(doc.id, binding);
      return binding.model;
    },
    retain(id: number) {
      leases.set(id, (leases.get(id) ?? 0) + 1);
    },
    unretain(id: number) {
      const next = (leases.get(id) ?? 0) - 1;
      if (next > 0) {
        leases.set(id, next);
        return;
      }
      leases.delete(id);
      if (pendingRelease.delete(id)) {
        const binding = bindings.get(id);
        bindings.delete(id);
        binding?.dispose();
      }
    },
    release(id: number) {
      if ((leases.get(id) ?? 0) > 0) {
        pendingRelease.add(id);
        return;
      }
      pendingRelease.delete(id);
      const binding = bindings.get(id);
      bindings.delete(id);
      binding?.dispose();
    },
  };
}

function createSharedFileEditorModel(
  monaco: MonacoApi,
  doc: EditorDocument,
  config: UiConfigService,
  updateContent: UpdateContent,
) {
  const monacoEditor = monaco.editor;
  const scope = effectScope();
  const model = scope.run(() => {
    const model = monacoEditor.createModel(
      doc.content,
      doc.language,
      monaco.Uri.from({
        scheme: "harness-editor",
        path: `/${doc.id}/${crypto.randomUUID()}/${doc.name}`,
      }),
    );
    let modelContent = model.getValue();
    let hasBaseline = !doc.loading && doc.error === undefined;
    let applyingContent = false;
    const listener = model.onDidChangeContent((event) => {
      if (applyingContent) return;
      const isCurrentEdit =
        modelContent === doc.content && event.versionId === model.getVersionId();
      modelContent = model.getValue();
      updateContent(modelContent, isCurrentEdit ? event : undefined);
    });
    onScopeDispose(() => {
      listener.dispose();
      model.dispose();
    });

    watch(
      [() => doc.content, () => doc.loading, () => doc.error],
      ([content, loading, error]) => {
        const initialLoad = !hasBaseline;
        if (initialLoad && (loading || error !== undefined)) return;
        hasBaseline = true;
        if (modelContent === content) return;
        applyingContent = true;
        try {
          if (initialLoad) {
            model.setValue(content);
            return;
          }
          const eol = content.match(/\r\n|\n/)?.[0];
          if (eol) {
            model.setEOL(
              eol === "\r\n"
                ? monacoEditor.EndOfLineSequence.CRLF
                : monacoEditor.EndOfLineSequence.LF,
            );
          }
          model.pushEditOperations(
            [],
            [{ range: model.getFullModelRange(), text: content }],
            () => null,
          );
        } finally {
          applyingContent = false;
          modelContent = model.getValue();
        }
      },
    );
    watch(
      () => doc.language,
      (language) => {
        if (language) monacoEditor.setModelLanguage(model, language);
      },
    );
    const editorOptions = config.use(EditorOptionsField);
    const languageSettings = config.use(EditorLanguageSettingsField);
    watchEffect(() => {
      const options = {
        ...editorOptions.value,
        ...(doc.language
          ? languageSettings.value?.[doc.language]?.options
          : undefined),
      };
      model.updateOptions({
        tabSize: (options.tabSize as number | undefined) ?? 2,
        indentSize: "tabSize",
        insertSpaces: (options.insertSpaces as boolean | undefined) ?? true,
      });
    });
    return model;
  })!;
  return { model, dispose: () => scope.stop() };
}

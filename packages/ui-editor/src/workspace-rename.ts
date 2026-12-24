import {
  FsError,
  FsPermissionError,
  type FsPath,
  type FsService,
} from "@harness/fs";
import * as monaco from "monaco-editor";
import { StandaloneServices } from "monaco-editor/esm/vs/editor/standalone/browser/standaloneServices.js";
import {
  IBulkEditService,
  ResourceEdit,
  ResourceTextEdit,
} from "monaco-editor/esm/vs/editor/browser/services/bulkEditService.js";
import { UndoRedoGroup } from "monaco-editor/esm/vs/platform/undoRedo/common/undoRedo.js";
import type { UiEditorService } from "./service.ts";
import type { EditorDocument } from "./types.ts";
import { fileEditorModel } from "./file-model.ts";
import { hasInvalidDotSegments, resolveRenameResourcePath } from "./resource-uri.ts";

type BulkService = {
  apply(
    edits: monaco.languages.WorkspaceEdit | monaco.languages.WorkspaceEdit["edits"],
    options?: {
      editor?: monaco.editor.ICodeEditor;
      code?: string;
      label?: string;
    },
  ): Promise<{ isApplied: boolean; ariaSummary: string }>;
};
type Handler = BulkService["apply"];
const RENAME_HANDLERS = Symbol.for("harness:ui-editor:workspace-rename-handlers");

type BulkServiceWithHandlers = BulkService & {
  [RENAME_HANDLERS]?: Map<monaco.editor.ICodeEditor, Handler>;
};

function getRenameHandlers(bulk: BulkServiceWithHandlers): Map<monaco.editor.ICodeEditor, Handler> {
  let map = bulk[RENAME_HANDLERS];
  if (!map) {
    map = new Map<monaco.editor.ICodeEditor, Handler>();
    bulk[RENAME_HANDLERS] = map;
    const original = bulk.apply.bind(bulk);
    bulk.apply = (edits, applyOptions) => {
      const handler =
        applyOptions?.code === "undoredo.rename" && applyOptions.editor
          ? map!.get(applyOptions.editor)
          : undefined;
      return handler ? handler(edits, applyOptions) : original(edits, applyOptions);
    };
  }
  return map;
}

export interface WorkspaceRenameOptions {
  readonly isPathInScope?: (path: FsPath) => boolean;
  readonly resolveResourcePath?: (uri: monaco.Uri, sourceDocument?: EditorDocument) => FsPath | undefined;
}

export function bindWorkspaceRename(
  editorService: UiEditorService,
  fs: FsService,
  view: monaco.editor.ICodeEditor,
  reportError: (message: string) => void,
  options?: WorkspaceRenameOptions,
): () => void {
  const bulk = StandaloneServices.get(IBulkEditService) as BulkServiceWithHandlers;
  const handlers = getRenameHandlers(bulk);

  handlers.set(view, async (input) => {
    try {
      const source = view.getModel();
      if (!source) throw new Error("Rename editor is no longer open");
      const sourceVersion = source.getVersionId();
      const sourceDoc = editorService.getDocumentById(Number(source.uri.path.split("/")[1]));
      const sourceDocKey = sourceDoc?.key;
      const inScope = (path: FsPath) => options?.isPathInScope?.(path) ?? true;
      const current = () =>
        view.getModel() === source &&
        !source.isDisposed() &&
        sourceDoc !== undefined &&
        editorService.getDocumentById(sourceDoc.id) === sourceDoc &&
        sourceDoc.key === sourceDocKey &&
        inScope(sourceDoc.path);

      const edits = (
        Array.isArray(input) ? input : ResourceEdit.convert(input)
      ) as monaco.languages.WorkspaceEdit["edits"];
      if (
        edits.some(
          (edit) =>
            !(edit instanceof ResourceTextEdit) ||
            !("textEdit" in edit) ||
            edit.textEdit.insertAsSnippet ||
            edit.textEdit.eol !== undefined,
        )
      ) {
        throw new Error(
          "Rename supports text replacements only; file, snippet and EOL changes are unsupported",
        );
      }

      const pending = new Map<
        monaco.editor.ITextModel,
        {
          document: EditorDocument;
          version: number;
          content: string;
          edits: monaco.editor.IIdentifiedSingleEditOperation[];
        }
      >();

      for (const edit of edits as monaco.languages.IWorkspaceTextEdit[]) {
        let document: EditorDocument | undefined;
        if (edit.resource.toString() === source.uri.toString()) {
          document = sourceDoc;
        } else if (
          (edit.resource.scheme === "file" && !edit.resource.query && !edit.resource.fragment) ||
          (edit.resource.scheme === "harness-fs" && !edit.resource.fragment)
        ) {
          if (hasInvalidDotSegments(edit.resource.path)) {
            throw new Error("Invalid rename path");
          }
          const resolved =
            options?.resolveResourcePath?.(edit.resource, sourceDoc) ??
            resolveRenameResourcePath(edit.resource, sourceDoc?.path);
          if (resolved && inScope(resolved)) {
            document = await editorService.openDocument(resolved);
          }
        }
        if (
          !document ||
          !inScope(document.path) ||
          document.loading ||
          document.offline ||
          !document.capabilities.write ||
          document.error ||
          document.binary ||
          document.tooLarge ||
          document.externalDeleted
        ) {
          throw new Error("Rename target is unavailable or outside the active workspace");
        }
        const model = editorService[fileEditorModel](document, monaco);
        if (model.getValue() !== document.content) {
          throw new Error("Rename working copy is synchronizing");
        }
        if (typeof edit.versionId === "number" && edit.versionId !== model.getVersionId()) {
          throw new Error("Rename target changed since the provider computed its edits");
        }
        const range = edit.textEdit.range;
        if (
          !range ||
          ![
            range.startLineNumber,
            range.startColumn,
            range.endLineNumber,
            range.endColumn,
          ].every(Number.isInteger) ||
          !monaco.Range.equalsRange(model.validateRange(range), range) ||
          typeof edit.textEdit.text !== "string"
        ) {
          throw new Error("Rename provider returned an invalid text range");
        }
        let item = pending.get(model);
        if (!item) {
          item = { document, version: model.getVersionId(), content: document.content, edits: [] };
          pending.set(model, item);
        }
        item.edits.push({ range, text: edit.textEdit.text });
      }

      for (const [model, item] of pending) {
        const ranges = item.edits
          .map((edit) => monaco.Range.lift(edit.range))
          .sort((a, b) => monaco.Range.compareRangesUsingStarts(a, b));
        if (
          ranges.some(
            (range, index) =>
              index > 0 &&
              monaco.Range.areIntersectingOrTouching(ranges[index - 1]!, range) &&
              monaco.Position.compare(
                ranges[index - 1]!.getEndPosition(),
                range.getStartPosition(),
              ) > 0,
          )
        ) {
          throw new Error("Rename provider returned overlapping edits");
        }
        const stat = await fs.stat(item.document.path);
        if (stat.type !== "file") {
          throw new Error("Rename target is not a file");
        }
        if (stat.writable === false) {
          throw new FsError(
            FsPermissionError.create({ path: item.document.path, readonly: true }),
            "Rename target is read-only",
          );
        }
        if (model.isDisposed()) throw new Error("Rename target closed");
      }

      const validate = () => {
        if (!current() || source.getVersionId() !== sourceVersion) {
          throw new Error("Workspace or rename editor changed");
        }
        for (const [model, item] of pending) {
          if (
            model.isDisposed() ||
            editorService.getDocument(item.document.path) !== item.document ||
            item.document.content !== item.content ||
            model.getVersionId() !== item.version ||
            item.document.loading ||
            item.document.offline ||
            !item.document.capabilities.write ||
            item.document.error ||
            item.document.externalDeleted
          ) {
            throw new Error("Rename target changed while preparing the batch");
          }
        }
      };

      validate();
      if (!pending.size) return { isApplied: false, ariaSummary: "No edits" };
      const group = new UndoRedoGroup();
      for (const [model, item] of pending) {
        model.pushStackElement();
        // Monaco's internal fourth argument groups native model undo elements across resources.
        const groupedModel = model as monaco.editor.ITextModel & {
          pushEditOperations(
            before: monaco.Selection[],
            edits: monaco.editor.IIdentifiedSingleEditOperation[],
            cursor: () => null,
            group: unknown,
          ): unknown;
        };
        groupedModel.pushEditOperations([], item.edits, () => null, group);
        model.pushStackElement();
      }
      return { isApplied: true, ariaSummary: `Renamed in ${pending.size} files` };
    } catch (error) {
      reportError(error instanceof Error ? error.message : String(error));
      throw error;
    }
  });

  return () => {
    handlers.delete(view);
  };
}

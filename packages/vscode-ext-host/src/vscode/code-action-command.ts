import type { VscodeLanguagesCompatService } from "@harness/vscode-languages-compat";
import {
  CodeAction,
  CodeActionKind,
  Range,
  SnippetString,
  SnippetTextEdit,
  TextEdit,
  Uri,
  WorkspaceEdit,
  type Command,
  type TextDocumentData,
} from "@harness/vscode-types";
import type { ExtHostBridge } from "./bridge.ts";

type QueryResult = Parameters<
  Parameters<VscodeLanguagesCompatService["executeCodeActionProvider"]>[3]
>[0][number];
type NativeAction = Exclude<QueryResult, { reference: unknown }>;

function reviveNativeEdit(entries: NonNullable<NativeAction["edits"]>): WorkspaceEdit {
  const result = new WorkspaceEdit();
  for (const entry of entries) {
    const { metadata } = entry;
    if ("resource" in entry) {
      const uri = Uri.from(entry.resource);
      const { range, text, eol, insertAsSnippet } = entry.textEdit;
      const newEol = eol === undefined ? undefined : eol === 0 ? 1 : 2;
      if (newEol !== undefined && range.startLineNumber === 0) {
        result.set(uri, [[TextEdit.setEndOfLine(newEol), metadata]]);
        continue;
      }
      const target = new Range(
        range.startLineNumber - 1,
        range.startColumn - 1,
        range.endLineNumber - 1,
        range.endColumn - 1,
      );
      const edit = insertAsSnippet
        ? new SnippetTextEdit(target, new SnippetString(text))
        : Object.assign(new TextEdit(target, text), { newEol });
      result.set(uri, [[edit, metadata]]);
      continue;
    }
    const { oldResource, newResource, options } = entry;
    if (oldResource && newResource) {
      result.renameFile(Uri.from(oldResource), Uri.from(newResource), options, metadata);
    } else if (oldResource) {
      result.deleteFile(Uri.from(oldResource), options, metadata);
    } else if (newResource) {
      result.createFile(Uri.from(newResource), options, metadata);
    }
  }
  return result;
}

function reviveAction(bridge: ExtHostBridge, action: QueryResult): CodeAction | Command {
  if ("reference" in action) {
    const { reader, listId, itemIndex } = action.reference;
    const original = bridge.commandHandlers.get(reader)?.(listId, itemIndex) as
      | CodeAction
      | Command
      | undefined;
    if (!original) throw new Error("Code action query result expired before delivery");
    if (typeof original.command === "string") return original as Command;
    const value = original as CodeAction;
    const kind = value.kind && new CodeActionKind(value.kind.value);
    return Object.assign(new CodeAction(value.title, kind), value, { kind });
  }
  return Object.assign(
    new CodeAction(action.title, action.kind === undefined ? undefined : new CodeActionKind(action.kind)),
    {
      command: action.command,
      edit: action.edits && reviveNativeEdit(action.edits),
      isPreferred: action.isPreferred,
    },
  );
}

export function registerCodeActionCommand(
  bridge: ExtHostBridge,
  openTextDocument: (uri: Uri) => Promise<TextDocumentData>,
): void {
  let nextQuery = 0;
  bridge.commandHandlers.set("vscode.executeCodeActionProvider", async (
    uri, range, kind, itemResolveCount,
  ) => {
    if (
      !Uri.isUri(uri) ||
      !Range.isRange(range) ||
      (kind != null && typeof kind !== "string") ||
      (itemResolveCount != null && typeof itemResolveCount !== "number")
    ) {
      throw new TypeError("Expected a document URI, range or selection, optional kind and resolve count");
    }
    const document = await openTextDocument(uri);
    const receive = `__lang.receiveCodeActionQuery.${++nextQuery}`;
    let result: (CodeAction | Command)[] | undefined;
    bridge.commandHandlers.set(receive, (actions) => {
      result = (actions as QueryResult[]).map((action) => reviveAction(bridge, action));
    });
    try {
      await bridge.callMain(
        "languages.executeCodeActionProvider",
        uri.toJSON(),
        { range, kind: kind ?? undefined, itemResolveCount: itemResolveCount ?? undefined },
        document.toJSON(),
        receive,
      );
      if (!result) throw new Error("Code action query finished without a result");
      return result;
    } finally {
      bridge.commandHandlers.delete(receive);
    }
  });
}

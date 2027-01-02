import { randomUUID } from "node:crypto";
import type { VscodeLanguagesCompatService } from "@harness/vscode-languages-compat";
import {
  Position,
  Range,
  SnippetString,
  SnippetTextEdit,
  TextEdit,
  Uri,
  WorkspaceEdit,
  type TextDocumentData,
} from "@harness/vscode-types";
import type { ExtHostBridge } from "./bridge.ts";

type RenameResult = Awaited<ReturnType<VscodeLanguagesCompatService["executeRenameProvider"]>>;
type RenamePreparation = Awaited<ReturnType<VscodeLanguagesCompatService["prepareRename"]>>;

function reviveNativeEdits(entries: Extract<RenameResult, { edits: unknown }>["edits"]): WorkspaceEdit {
  const result = new WorkspaceEdit();
  for (const entry of entries) {
    const uri = Uri.from(entry.uri);
    const { metadata } = entry;
    switch (entry.type) {
      case "text": {
        const range = Range.of(entry.edit.range);
        const edit = entry.insertAsSnippet
          ? new SnippetTextEdit(range, new SnippetString(entry.edit.newText))
          : Object.assign(new TextEdit(range, entry.edit.newText), { newEol: entry.edit.newEol });
        result.set(uri, [[edit, metadata]]);
        break;
      }
      case "create":
        result.createFile(uri, entry.options, metadata);
        break;
      case "delete":
        result.deleteFile(uri, entry.options, metadata);
        break;
      case "rename":
        result.renameFile(uri, Uri.from(entry.target), entry.options, metadata);
        break;
    }
  }
  return result;
}

export function registerRenameCommands(
  bridge: ExtHostBridge,
  openTextDocument: (uri: Uri) => Promise<TextDocumentData>,
): void {
  bridge.commandHandlers.set("vscode.prepareRename", async (uri, position) => {
    if (!Uri.isUri(uri) || !Position.isPosition(position)) {
      throw new TypeError("Expected a document URI and position");
    }
    const document = await openTextDocument(uri);
    const prepared = (await bridge.callMain(
      "languages.prepareRename",
      uri.toJSON(),
      { line: position.line, character: position.character },
      document.toJSON(),
    )) as RenamePreparation;
    return prepared && { range: Range.of(prepared.range), placeholder: prepared.placeholder };
  });

  bridge.commandHandlers.set("vscode.executeDocumentRenameProvider", async (uri, position, newName) => {
    if (!Uri.isUri(uri) || !Position.isPosition(position) || typeof newName !== "string") {
      throw new TypeError("Expected a document URI, position and new name");
    }
    const document = await openTextDocument(uri);
    const query = "__lang.renameQuery." + randomUUID();
    let original: WorkspaceEdit | undefined;
    bridge.commandHandlers.set(query, (value) => {
      if (value instanceof WorkspaceEdit) original = value;
    });
    try {
      const result = (await bridge.callMain(
        "languages.executeRenameProvider",
        uri.toJSON(),
        { line: position.line, character: position.character },
        newName,
        document.toJSON(),
        query,
      )) as RenameResult;
      if ("edits" in result) return reviveNativeEdits(result.edits);
      if (!original) throw new Error("Rename query finished without its provider edit");
      return original;
    } finally {
      bridge.commandHandlers.delete(query);
    }
  });
}

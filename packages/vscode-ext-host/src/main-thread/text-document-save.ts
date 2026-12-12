import type { VscodeTextDocument, VscodeWorkspaceCompatService } from "@harness/vscode-workspace-compat";
import { TextDocumentSaveReason, type TextEdit } from "@harness/vscode-types";

type SaveWorkspace = Pick<VscodeWorkspaceCompatService, "getTextDocument" | "applySaveEdits">;
type Execute = (command: string, args: unknown[], signal: AbortSignal) => Promise<unknown>;

export async function runTextDocumentSaveParticipants(
  workspace: SaveWorkspace,
  document: VscodeTextDocument,
  execute: Execute,
  isCurrent: () => boolean,
): Promise<void> {
  const signal = AbortSignal.timeout(1500);
  try {
    const ids = (await execute("__ws.textSaveParticipants", [], signal)) as number[] | undefined;
    for (const id of ids ?? []) {
      if (signal.aborted || !isCurrent() || workspace.getTextDocument(document.fileName) !== document)
        return;
      const snapshot = document.toJSON();
      const edits = (await execute(
        "__ws.participateInTextSave",
        [id, snapshot, TextDocumentSaveReason.Manual],
        signal,
      )) as TextEdit[] | undefined;
      if (signal.aborted || !isCurrent()) return;
      if (edits?.length) workspace.applySaveEdits(document, snapshot.version, edits);
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  }
}

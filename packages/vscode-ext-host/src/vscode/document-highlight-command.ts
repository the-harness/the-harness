import { DocumentHighlight, Position, Range, Uri, type TextDocumentData } from "@harness/vscode-types";
import type { ExtHostBridge } from "./bridge.ts";

export function registerDocumentHighlightCommand(
  bridge: ExtHostBridge,
  openTextDocument: (uri: Uri) => Promise<TextDocumentData>,
): void {
  bridge.commandHandlers.set("vscode.executeDocumentHighlights", async (uri, position) => {
    if (!Uri.isUri(uri) || !Position.isPosition(position)) {
      throw new TypeError("Expected a document URI and position");
    }
    const document = await openTextDocument(uri);
    const highlights = (await bridge.callMain(
      "languages.executeDocumentHighlights",
      uri.toJSON(),
      { line: position.line, character: position.character },
      document.toJSON(),
    )) as DocumentHighlight[] | undefined;
    return highlights?.map(({ range, kind }) => new DocumentHighlight(Range.of(range), kind));
  });
}

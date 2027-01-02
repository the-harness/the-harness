import { FoldingRange, Uri, type TextDocumentData } from "@harness/vscode-types";
import type { ExtHostBridge } from "./bridge.ts";

export function registerFoldingRangeCommand(
  bridge: ExtHostBridge,
  openTextDocument: (uri: Uri) => Promise<TextDocumentData>,
): void {
  bridge.commandHandlers.set("vscode.executeFoldingRangeProvider", async (uri) => {
    if (!Uri.isUri(uri)) throw new TypeError("Expected a document URI");
    const document = await openTextDocument(uri);
    const ranges = (await bridge.callMain(
      "languages.executeFoldingRangeProvider",
      uri.toJSON(),
      document.toJSON(),
    )) as FoldingRange[];
    return ranges.map(({ start, end, kind }) => new FoldingRange(start, end, kind));
  });
}

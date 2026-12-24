import { CodeLens, Range, Uri, type Command, type TextDocumentData } from "@harness/vscode-types";
import type { ExtHostBridge } from "./bridge.ts";

function reviveLens(bridge: ExtHostBridge, { range, command }: CodeLens): CodeLens {
  const prefix = "__lang.acceptCodeLens.";
  if (command?.command.startsWith(prefix)) {
    const provider = command.command.slice(prefix.length);
    const read = bridge.commandHandlers.get(`__lang.readCodeLensCommand.${provider}`);
    command = read?.(...(command.arguments ?? [])) as Command | undefined;
  }
  return new CodeLens(Range.of(range), command);
}

export function registerCodeLensCommand(
  bridge: ExtHostBridge,
  openTextDocument: (uri: Uri) => Promise<TextDocumentData>,
): void {
  let nextQuery = 0;
  bridge.commandHandlers.set("vscode.executeCodeLensProvider", async (uri, itemResolveCount) => {
    if (!Uri.isUri(uri) || (itemResolveCount != null && typeof itemResolveCount !== "number")) {
      throw new TypeError("Expected a document URI and optional resolve count");
    }
    const document = await openTextDocument(uri);
    const receive = `__lang.receiveCodeLensQuery.${++nextQuery}`;
    let result: CodeLens[] | undefined;
    bridge.commandHandlers.set(receive, (lenses) => {
      result = (lenses as CodeLens[]).map((lens) => reviveLens(bridge, lens));
    });
    try {
      await bridge.callMain(
        "languages.executeCodeLensProvider",
        uri.toJSON(),
        itemResolveCount ?? undefined,
        document.toJSON(),
        receive,
      );
      if (!result) throw new Error("CodeLens query finished without a result");
      return result;
    } finally {
      bridge.commandHandlers.delete(receive);
    }
  });
}

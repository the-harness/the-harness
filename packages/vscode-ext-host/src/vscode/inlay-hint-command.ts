import {
  InlayHint,
  InlayHintLabelPart,
  Location,
  MarkdownString,
  Position,
  Range,
  TextEdit,
  Uri,
  type Command,
  type TextDocumentData,
} from "@harness/vscode-types";
import type { ExtHostBridge } from "./bridge.ts";

function reviveMarkdown(value: string | MarkdownString | undefined) {
  if (typeof value !== "object" || !value) return value;
  return Object.assign(new MarkdownString(value.value, value.supportThemeIcons), value, {
    baseUri: value.baseUri && Uri.from(value.baseUri),
  });
}

function reviveLabelCommand(bridge: ExtHostBridge, command?: Command): Command | undefined {
  const prefix = "__lang.acceptInlayHint.";
  if (!command?.command.startsWith(prefix)) return command;
  const provider = command.command.slice(prefix.length);
  const read = bridge.commandHandlers.get(`__lang.readInlayHintCommand.${provider}`);
  return read?.(...(command.arguments ?? [])) as Command | undefined;
}

function reviveInlayHint(bridge: ExtHostBridge, hint: InlayHint): InlayHint {
  const label =
    typeof hint.label === "string"
      ? hint.label
      : hint.label.map(({ value, tooltip, location, command }) =>
          Object.assign(new InlayHintLabelPart(value), {
            tooltip: reviveMarkdown(tooltip),
            location: location && new Location(Uri.from(location.uri), Range.of(location.range)),
            command: reviveLabelCommand(bridge, command),
          }),
        );
  return Object.assign(new InlayHint(Position.of(hint.position), label, hint.kind), {
    tooltip: reviveMarkdown(hint.tooltip),
    textEdits: hint.textEdits?.map(({ range, newText, newEol }) =>
      Object.assign(new TextEdit(Range.of(range), newText), { newEol }),
    ),
    paddingLeft: hint.paddingLeft,
    paddingRight: hint.paddingRight,
  });
}

export function registerInlayHintCommand(
  bridge: ExtHostBridge,
  openTextDocument: (uri: Uri) => Promise<TextDocumentData>,
): void {
  let nextQuery = 0;
  bridge.commandHandlers.set("vscode.executeInlayHintProvider", async (uri, range) => {
    if (!Uri.isUri(uri) || !Range.isRange(range)) {
      throw new TypeError("Expected a document URI and range");
    }
    const document = await openTextDocument(uri);
    const receive = `__lang.receiveInlayHintQuery.${++nextQuery}`;
    let result: InlayHint[] | undefined;
    bridge.commandHandlers.set(receive, (hints) => {
      result = (hints as InlayHint[]).map((hint) => reviveInlayHint(bridge, hint));
    });
    try {
      await bridge.callMain(
        "languages.executeInlayHintProvider",
        uri.toJSON(),
        range,
        document.toJSON(),
        receive,
      );
      if (!result) throw new Error("Inlay hint query finished without a result");
      return result;
    } finally {
      bridge.commandHandlers.delete(receive);
    }
  });
}

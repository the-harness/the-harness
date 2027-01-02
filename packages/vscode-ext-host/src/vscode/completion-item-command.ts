import {
  CompletionItem,
  CompletionList,
  MarkdownString,
  Position,
  Range,
  SnippetString,
  TextEdit,
  Uri,
  type Command,
  type TextDocumentData,
} from "@harness/vscode-types";
import type { ExtHostBridge } from "./bridge.ts";

function reviveEdit(edit: TextEdit): TextEdit {
  return Object.assign(new TextEdit(Range.of(edit.range), edit.newText), { newEol: edit.newEol });
}

function reviveItem(item: CompletionItem, bridge: ExtHostBridge): CompletionItem {
  const { range, documentation, insertText, command, textEdit, additionalTextEdits } = item;
  const result = Object.assign(new CompletionItem(item.label, item.kind), item);
  if (range) {
    result.range = "inserting" in range
      ? { inserting: Range.of(range.inserting), replacing: Range.of(range.replacing) }
      : Range.of(range);
  }
  if (documentation && typeof documentation === "object") {
    result.documentation = Object.assign(
      new MarkdownString(documentation.value, documentation.supportThemeIcons),
      documentation,
      { baseUri: documentation.baseUri && Uri.from(documentation.baseUri) },
    );
  }
  if (insertText && typeof insertText === "object") result.insertText = new SnippetString(insertText.value);
  result.textEdit = textEdit && reviveEdit(textEdit);
  result.additionalTextEdits = additionalTextEdits?.map(reviveEdit);
  const prefix = "__lang.acceptCompletion.";
  if (command?.command.startsWith(prefix)) {
    const provider = command.command.slice(prefix.length);
    const read = bridge.commandHandlers.get(`__lang.readCompletionCommand.${provider}`);
    result.command = read?.(...(command.arguments ?? [])) as Command | undefined;
  }
  return result;
}

export function registerCompletionItemCommand(
  bridge: ExtHostBridge,
  openTextDocument: (uri: Uri) => Promise<TextDocumentData>,
): void {
  let nextQuery = 0;
  bridge.commandHandlers.set("vscode.executeCompletionItemProvider", async (
    uri, position, triggerCharacter, itemResolveCount,
  ) => {
    if (
      !Uri.isUri(uri) ||
      !Position.isPosition(position) ||
      (triggerCharacter != null && typeof triggerCharacter !== "string") ||
      (itemResolveCount != null && typeof itemResolveCount !== "number")
    ) {
      throw new TypeError("Expected a document URI, position, optional trigger character and resolve count");
    }
    const document = await openTextDocument(uri);
    const receive = `__lang.receiveCompletionQuery.${++nextQuery}`;
    let result: CompletionList | undefined;
    bridge.commandHandlers.set(receive, (value) => {
      const { items, isIncomplete } = value as CompletionList;
      // Recover worker-owned command arguments before the editor releases the provider list.
      result = new CompletionList(items.map((item) => reviveItem(item, bridge)), isIncomplete);
    });
    try {
      await bridge.callMain(
        "languages.executeCompletionItemProvider",
        uri.toJSON(),
        {
          position: { line: position.line, character: position.character },
          triggerCharacter: triggerCharacter ?? undefined,
          itemResolveCount: itemResolveCount ?? undefined,
        },
        document.toJSON(),
        receive,
      );
      if (!result) throw new Error("Completion query finished without a result");
      return result;
    } finally {
      bridge.commandHandlers.delete(receive);
    }
  });
}

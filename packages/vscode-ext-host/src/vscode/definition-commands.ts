import {
  Location,
  Position,
  Range,
  Uri,
  type LocationLink,
  type TextDocumentData,
} from "@harness/vscode-types";
import type { ExtHostBridge } from "./bridge.ts";
import { isWorkspaceFileScheme } from "../workspace-uri.ts";

export function registerDefinitionCommands(
  bridge: ExtHostBridge,
  openTextDocument: (uri: Uri) => Promise<TextDocumentData>,
): void {
  for (const [command, kind] of [
    ["vscode.executeDefinitionProvider", "definition"],
    ["vscode.executeTypeDefinitionProvider", "typeDefinition"],
    ["vscode.executeDeclarationProvider", "declaration"],
  ] as const) {
    bridge.commandHandlers.set(command, async (uri, position) => {
      if (!Uri.isUri(uri) || !Position.isPosition(position))
        throw new TypeError("Expected a document URI and position");
      const document = await openTextDocument(uri);
      const locations = (await bridge.callMain(
        "languages.executeDefinitionProvider",
        kind,
        uri.toJSON(),
        position,
        isWorkspaceFileScheme(uri.scheme) ? undefined : document.toJSON(),
      )) as (Location | LocationLink)[];
      return locations.map(reviveLocation);
    });
  }
}

export function reviveLocation(location: Location | LocationLink): Location | LocationLink {
  if (!("targetUri" in location)) {
    return new Location(Uri.from(location.uri), Range.of(location.range));
  }
  return {
    targetUri: Uri.from(location.targetUri),
    targetRange: Range.of(location.targetRange),
    targetSelectionRange: location.targetSelectionRange && Range.of(location.targetSelectionRange),
    originSelectionRange: location.originSelectionRange && Range.of(location.originSelectionRange),
  };
}

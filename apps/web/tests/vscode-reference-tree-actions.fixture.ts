import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import { appScope } from "./app-scope.ts";

export function execute(command: string) {
  return appScope().get(ExtensionHostClientService).executeCommand(command);
}

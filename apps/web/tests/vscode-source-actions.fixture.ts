import { VscodeCommandsCompatService } from "@harness/vscode-commands-compat";
import { VscodeWindowCompatService } from "@harness/vscode-window-compat";
import { appScope } from "./app-scope.ts";

export async function command(id: string): Promise<void> {
  await appScope().get(VscodeCommandsCompatService).executeCommand(id);
}

export function text(): string | undefined {
  return appScope().get(VscodeWindowCompatService).activeTextEditor.value?.document.getText();
}

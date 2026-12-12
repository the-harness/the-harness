import { UiCommandsService } from "@harness/ui-commands";
import { UiWebviewService } from "@harness/ui-webview";
import { UiSessionsService } from "@harness/ui-sessions";
import { UiWorkspaceService } from "@harness/ui-workspace";
import { appScope } from "./app-scope.ts";

export function ready() {
  return appScope().get(UiCommandsService).has("harness.notebook.inspect");
}

export function openWorkspace(root: string) {
  const scope = appScope();
  const workspace = scope.get(UiWorkspaceService).createWorkspace({ folders: [root] });
  scope.get(UiSessionsService).newSession(workspace.id);
}

export async function snapshot() {
  const scope = appScope();
  return {
    panels: [...scope.get(UiWebviewService).panels.values()].map(({ id, title }) => ({ id, title })),
    notebooks: await scope.get(UiCommandsService).execute("harness.notebook.inspect"),
  };
}

export async function previewConcurrently() {
  const commands = appScope().get(UiCommandsService);
  await Promise.all([
    commands.execute("harness.notebook.preview"),
    commands.execute("harness.notebook.preview"),
  ]);
}

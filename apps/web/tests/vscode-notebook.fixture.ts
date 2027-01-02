import { UiCommandsService } from "@harness/ui-commands";
import { UiWebviewService } from "@harness/ui-webview";
import { createTestSession } from "./local-session-catalog.ts";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { appScope } from "./app-scope.ts";
import { resolveAppOsPath } from "./app-workspace.fixture.ts";

export function ready() {
  return appScope().get(UiCommandsService).has("harness.notebook.inspect");
}

export async function openWorkspace(root: string) {
  const scope = appScope();
  const workspace = scope
    .get(UiWorkspaceManagerService)
    .createWorkspace({ folders: [await resolveAppOsPath(root)] });
  createTestSession(scope, workspace.id);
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

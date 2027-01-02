import { UiSlashCommandsService } from "@harness/slash-commands/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { appScope } from "./app-scope.ts";

export function installFailureCommand(): void {
  const scope = appScope();
  const id = scope.get(UiSessionManagerService).current.value!.id;
  scope.run(() => {
    scope.get(UiChatManagerService).scope(id).get(UiSlashCommandsService).hooks.collect.use((_input, next) => [
      { name: "failure-fixture", description: "Fixture command failure", requiresArgs: true,
        execute: async () => { throw new Error("Fixture command could not complete"); } },
      ...next(),
    ]);
  });
}

export function catalogsReady(): boolean {
  const scope = appScope();
  return scope.get(UiSessionManagerService).synced.value && scope.get(UiWorkspaceManagerService).synced.value;
}

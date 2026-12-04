import { inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionManager } from "@harness/session-manager";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { computed } from "reactivity";
import {
  SlashCommandsRpcContract,
  SlashCommandsStateSyncContract,
  type SlashCommandSummary,
} from "./contract.ts";
import { SlashCommandRegistry } from "./index.ts";

export function useSlashCommandsHandlers(): void {
  inject(SessionManager).useSessionSetup(() => {
    const registry = inject(SlashCommandRegistry);
    const host = new SyncedValueHost<SlashCommandSummary[]>(
      computed(() =>
        registry.commands.value.map((command) => ({
          name: command.name,
          description: command.description,
          argumentHint: command.argumentHint,
          requiresArgs: command.requiresArgs,
        })),
      ),
    );

    inject(StateSyncServerService).useHandlers(SlashCommandsStateSyncContract, {
      commands: () => host,
    });

    inject(RpcServerService).useHandlers(SlashCommandsRpcContract, {
      execute: ({ name, args }) => registry.execute(name, args),
    });
  });
}

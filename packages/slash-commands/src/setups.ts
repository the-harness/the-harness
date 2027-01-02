import { useAccessGuard, useRequestAccess } from "@harness/access";
import { defineSetup, inject, optionalInject, useSetup } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionRuntimeManager } from "@harness/session-runtime";
import {
  SessionControlCapability,
  SessionReadCapability,
} from "@harness/session-manager/access";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { computed } from "reactivity";
import {
  SlashCommandsRpcContract,
  SlashCommandsStateSyncContract,
  type SlashCommandSummary,
} from "./contract.ts";
import { SlashCommandRegistry } from "./index.ts";

export const useSlashCommandsStateSyncHandlers = defineSetup(() => {
  inject(SessionRuntimeManager).hooks.setup.use((_, next) => {
    useSetup(() => {
      const registry = optionalInject(SlashCommandRegistry);
      const requestAccess = useRequestAccess();
      const host = new SyncedValueHost<SlashCommandSummary[]>(
        computed(() =>
          (registry?.commands.value ?? []).map((command) => ({
            name: command.name,
            description: command.description,
            argumentHint: command.argumentHint,
            requiresArgs: command.requiresArgs,
          })),
        ),
      );
      useAccessGuard(SlashCommandsStateSyncContract.endpoints.commands.readRoute, (a) =>
        a.can(SessionReadCapability.create()),
      );
      inject(StateSyncServerService).useHandlers(SlashCommandsStateSyncContract, {
        commands: ({ meta }) =>
          requestAccess(meta).can(SessionControlCapability.create()) ? host : [],
      });
    });
    next();
  });
});

export const useSlashCommandsRpcHandlers = defineSetup(() => {
  inject(SessionRuntimeManager).hooks.setup.use(({ scope }, next) => {
    useSetup(() => {
      useAccessGuard(SlashCommandsRpcContract.endpoints.execute.route, (a) =>
        a.can(SessionControlCapability.create()),
      );
      inject(RpcServerService).useHandlers(SlashCommandsRpcContract, {
        execute: ({ name, args }) => scope.get(SlashCommandRegistry).execute(name, args),
      });
    });
    next();
  });
});

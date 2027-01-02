import { optionalInject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { computed, type ComputedRef } from "vue";
import { SlashCommandsRpcContract, SlashCommandsStateSyncContract } from "../contract.ts";

export interface UiSlashCommand {
  readonly name: string;
  readonly description: string;
  readonly argumentHint?: string;
  readonly requiresArgs?: boolean;
  readonly execute: (args?: string) => void | Promise<void>;
}

// Extensible interface: collects frontend slash commands for the current session.
export interface UiSlashCommandsHooks {
  readonly collect: HookSlot<void, readonly UiSlashCommand[]>;
}

export class UiSlashCommandsService {
  readonly hooks: UiSlashCommandsHooks = {
    collect: new HookSlot(),
  };

  private readonly stateSync = optionalInject(StateSyncClientService)?.use(SlashCommandsStateSyncContract);
  private readonly rpc = optionalInject(RpcClientService)?.use(SlashCommandsRpcContract);

  readonly commands: ComputedRef<readonly UiSlashCommand[]> = computed(() => {
    const merged = new Map<string, UiSlashCommand>();
    for (const command of this.hooks.collect.run(undefined, () => [])) {
      if (!merged.has(command.name)) {
        merged.set(command.name, command);
      }
    }
    for (const remote of this.stateSync?.commands.value ?? []) {
      if (!merged.has(remote.name)) {
        merged.set(remote.name, {
          name: remote.name,
          description: remote.description,
          argumentHint: remote.argumentHint,
          requiresArgs: remote.requiresArgs,
          execute: async (args) => {
            await this.rpc?.execute({ name: remote.name, args });
          },
        });
      }
    }
    return [...merged.values()];
  });

  async execute(name: string, args?: string): Promise<boolean> {
    const command = this.commands.value.find((item) => item.name === name);
    if (!command) return false;
    await command.execute(args);
    return true;
  }
}

export { default as SlashCommandMenu } from "./SlashCommandMenu.vue";

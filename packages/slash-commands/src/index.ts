import { HookSlot } from "@harness/hooks";
import { UserMessage } from "@harness/llm";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { ExtensibleVariants, variant } from "@harness/variants";
import { computed, type ComputedRef } from "reactivity";
import { z } from "zod";

export abstract class ChatSlashCommand extends ExtensibleVariants {
  declare readonly name: string;
  declare readonly description: string;
  readonly argumentHint?: string;
  readonly requiresArgs?: boolean;

  abstract execute(message: CommandMessage, context: SlashCommandContext): UserMessage | void;
}

@variant("core:chat:slash-builtin")
export class BuiltinSlashCommand extends ChatSlashCommand {
  override execute(_message: CommandMessage, _context: SlashCommandContext): UserMessage | void {}
}

@variant("core:chat:slash-skill")
export class SkillSlashCommand extends ChatSlashCommand {
  override readonly argumentHint = "[args]";

  override execute(_message: CommandMessage, _context: SlashCommandContext): UserMessage | void {}
}

@variant("core:chat:command")
export class CommandMessage extends UserMessage {
  declare readonly name: string;
  declare readonly args?: string;
}

export interface SlashCommandContext {
  readonly sessionId: string;
  readonly configure: (options: { modelId?: string; presetId?: string }) => void;
}

export class SlashCommandRegistry {
  readonly hooks = {
    collect: new HookSlot<void, readonly ChatSlashCommand[]>(),
  };

  readonly commands: ComputedRef<readonly ChatSlashCommand[]> = computed(() =>
    this.hooks.collect.run(undefined, () => []),
  );
}

export const SlashCommandsStateSyncContract = defineStateSyncContract("slash-commands", {
  commands: stateSync.value(z.array(ChatSlashCommand.schema()), { readonly: true }),
});

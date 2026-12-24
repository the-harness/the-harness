import { HookSlot } from "@harness/hooks";
import { UserMessage } from "@harness/llm";
import { ExtensibleVariants, variant } from "@harness/variants";
import { computed, type ComputedRef } from "reactivity";
import { z } from "zod";

export abstract class ChatSlashCommand extends ExtensibleVariants {
  declare readonly name: string;
  declare readonly description: string;
  readonly argumentHint?: string;
  readonly requiresArgs?: boolean;

  abstract execute(args?: string): void | Promise<void>;
}

@variant("core:chat:slash-builtin")
export class BuiltinSlashCommand extends ChatSlashCommand {
  override execute(_args?: string): void | Promise<void> {}
}

@variant("core:chat:slash-skill")
export class SkillSlashCommand extends ChatSlashCommand {
  override readonly argumentHint = "[args]";

  override execute(_args?: string): void | Promise<void> {}
}

@variant("core:chat:command")
export class CommandMessage extends UserMessage.withFields({
  name: z.string(),
  args: z.string().optional(),
}) {}

export class SlashCommandRegistry {
  readonly hooks = {
    collect: new HookSlot<void, readonly ChatSlashCommand[]>(),
  };

  readonly commands: ComputedRef<readonly ChatSlashCommand[]> = computed(() => {
    const collected = this.hooks.collect.run(undefined, () => []);
    const seen = new Set<string>();
    for (const command of collected) {
      if (seen.has(command.name)) {
        throw new Error(`Slash command '/${command.name}' is already registered`);
      }
      seen.add(command.name);
    }
    return collected;
  });

  async execute(name: string, args?: string): Promise<boolean> {
    const command = this.commands.value.find((item) => item.name === name);
    if (!command) return false;
    await command.execute(args);
    return true;
  }
}

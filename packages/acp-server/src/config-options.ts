import type {
  AvailableCommand,
  SessionConfigOption,
  SessionConfigSelectGroup,
  SessionConfigSelectOption,
  SessionModeState,
} from "@agentclientprotocol/sdk";
import type { AgentPresetRegistry } from "@harness/agent-preset";
import { ChatReasoningField } from "@harness/chat-session/types";
import type { LlmModelInfo } from "@harness/llm";
import { SessionMeta, type SessionSummary } from "@harness/session-catalog";
import type { SkillsService } from "@harness/skills";
import type { SlashCommandRegistry } from "@harness/slash-commands";

export function buildSessionModes(
  presetRegistry: AgentPresetRegistry,
  currentPresetId: string | undefined,
): SessionModeState | undefined {
  const presets = [...presetRegistry.presets.values()];
  if (presets.length === 0) return undefined;
  const resolved =
    (currentPresetId && presetRegistry.presets.has(currentPresetId)
      ? currentPresetId
      : presetRegistry.defaultId) ?? presets[0]!.id;
  return {
    currentModeId: resolved,
    availableModes: presets.map((preset) => ({
      id: preset.id,
      name: preset.name,
      description: preset.description ?? null,
    })),
  };
}

export function buildSessionConfigOptions(options: {
  readonly models: readonly LlmModelInfo[];
  readonly presetRegistry: AgentPresetRegistry;
  readonly summary: SessionSummary | undefined;
}): SessionConfigOption[] {
  const { models, presetRegistry, summary } = options;
  const result: SessionConfigOption[] = [];

  const modes = buildSessionModes(presetRegistry, summary?.presetId);
  if (modes) {
    result.push({
      id: "mode",
      name: "Agent Preset",
      description: "Coding agent preset for this session",
      category: "mode",
      type: "select",
      currentValue: modes.currentModeId,
      options: modes.availableModes.map((mode) => ({
        value: mode.id,
        name: mode.name,
        description: mode.description ?? null,
      })),
    });
  }

  const currentModel =
    models.find((item) => item.id === summary?.modelId) ?? models[0];
  if (models.length > 0 && currentModel) {
    const byProvider = new Map<string, SessionConfigSelectOption[]>();
    for (const model of models) {
      let list = byProvider.get(model.provider);
      if (!list) {
        list = [];
        byProvider.set(model.provider, list);
      }
      list.push({
        value: model.id,
        name: model.name,
        description: `${model.provider}/${model.id}`,
      });
    }
    const grouped: SessionConfigSelectGroup[] = [...byProvider.entries()].map(
      ([provider, items]) => ({
        group: provider,
        name: provider,
        options: items,
      }),
    );
    result.push({
      id: "model",
      name: "Model",
      description: "Language model used for this session",
      category: "model",
      type: "select",
      currentValue: currentModel.id,
      options: grouped.length === 1 ? grouped[0]!.options : grouped,
    });

    const choices = SessionMeta.deserialize(summary?.meta).get(ChatReasoningField) ?? {};
    const savedReasoning = choices[currentModel.id];

    if (Array.isArray(currentModel.reasoning) && currentModel.reasoning.length > 0) {
      const currentValue =
        typeof savedReasoning === "string" &&
        currentModel.reasoning.includes(savedReasoning)
          ? savedReasoning
          : typeof currentModel.defaultReasoning === "string" &&
              currentModel.reasoning.includes(currentModel.defaultReasoning)
            ? currentModel.defaultReasoning
            : currentModel.reasoning[0]!;
      result.push({
        id: "thought_level",
        name: "Reasoning Effort",
        description: "Reasoning depth for the active model",
        category: "thought_level",
        type: "select",
        currentValue,
        options: currentModel.reasoning.map((level) => ({
          value: level,
          name: level,
        })),
      });
    } else if (currentModel.reasoning === true) {
      const currentValue =
        typeof savedReasoning === "boolean"
          ? savedReasoning
          : typeof currentModel.defaultReasoning === "boolean"
            ? currentModel.defaultReasoning
            : false;
      result.push({
        id: "thought_level",
        name: "Thinking",
        description: "Enable extended thinking for the active model",
        category: "thought_level",
        type: "boolean",
        currentValue,
      });
    }
  }

  return result;
}

export function buildAvailableCommands(options: {
  readonly slashCommands: SlashCommandRegistry;
  readonly skills: SkillsService;
  readonly cwd?: string;
}): AvailableCommand[] {
  const { slashCommands, skills, cwd } = options;
  const commands: AvailableCommand[] = [];
  const seen = new Set<string>();

  for (const cmd of slashCommands.commands.value) {
    if (seen.has(cmd.name)) continue;
    seen.add(cmd.name);
    commands.push({
      name: cmd.name,
      description: cmd.description ?? cmd.name,
      input: cmd.argsHint ? { hint: cmd.argsHint } : null,
    });
  }

  for (const skill of skills.discover(cwd)) {
    if (skill.disableModelInvocation || seen.has(skill.name)) continue;
    seen.add(skill.name);
    commands.push({
      name: skill.name,
      description: skill.description || skill.name,
    });
  }

  return commands;
}

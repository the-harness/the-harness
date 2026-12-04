import { AgentLoop, SupplementaryField } from "@harness/agent-loop";
import {
  AgentPreset,
  AgentPresetRegistry,
  type AgentPresetIcon,
  type AgentPresetMode,
  type AgentPresetModel,
} from "@harness/agent-preset";
import { Context } from "@harness/context";
import { CwdService } from "@harness/cwd";
import { inject, optionalInject } from "@harness/di";
import { AssistantMessage, UserMessage } from "@harness/llm";
import { AcpModeField, ChatReasoningField } from "@harness/chat-session/types";
import { SessionCatalog, SessionMeta } from "@harness/session-catalog";
import { SlashCommandRegistry } from "@harness/slash-commands";
import { ToolCallService } from "@harness/tool-call";
import { SessionInteractionService } from "@harness/user-interaction";
import { variant } from "@harness/variants";
import { onScopeDispose, shallowRef } from "reactivity";
import { acpIcon } from "./icon.ts";
import {
  AcpSessionRuntime,
  probeAcpModels,
  type AcpSessionCapabilities,
} from "@harness/acp-runtime";

export interface AcpAgentPresetOptions {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly icon?: AgentPresetIcon;
  readonly command: string;
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly cwd?: string;
  readonly permissionMode?: "ask" | "auto";
}

@variant("core:acp-coding-agent:preset")
export class AcpAgentPreset extends AgentPreset {
  override readonly modelManaged = true;
  declare readonly command: string;
  declare readonly args?: readonly string[];
  declare readonly env?: Readonly<Record<string, string>>;
  declare readonly cwd?: string;
  declare readonly permissionMode?: "ask" | "auto";

  readonly #models = shallowRef<readonly AgentPresetModel[] | undefined>(undefined);
  readonly #defaultModelId = shallowRef<string | undefined>(undefined);
  readonly #modes = shallowRef<readonly AgentPresetMode[] | undefined>(undefined);
  readonly #defaultModeId = shallowRef<string | undefined>(undefined);
  #probed = false;

  override get models(): readonly AgentPresetModel[] | undefined {
    return this.#models.value;
  }

  override get defaultModelId(): string | undefined {
    return this.#defaultModelId.value;
  }

  override get modes(): readonly AgentPresetMode[] | undefined {
    return this.#modes.value;
  }

  override get defaultModeId(): string | undefined {
    return this.#defaultModeId.value;
  }

  #updateCapabilities(caps: AcpSessionCapabilities): void {
    if (caps.models.length > 0) {
      this.#models.value = caps.models.map((m) => ({
        id: m.id,
        name: m.name,
        provider: this.id,
        reasoning: m.reasoning,
        defaultReasoning: m.defaultReasoning,
        contextWindow: caps.contextWindow,
      }));
    }
    if (caps.currentModelId) {
      this.#defaultModelId.value = caps.currentModelId;
    }
    if (caps.modes.length > 0) {
      this.#modes.value = caps.modes;
    }
    if (caps.currentModeId) {
      this.#defaultModeId.value = caps.currentModeId;
    }
  }

  override prepare(): void {
    if (this.#probed || this.#models.value) return;
    this.#probed = true;
    const cwd = this.cwd ?? inject(CwdService).cwd;
    void probeAcpModels({
      command: this.command,
      args: this.args ?? [],
      env: this.env,
      cwd,
    })
      .then((caps) => this.#updateCapabilities(caps))
      .catch(() => {});
  }

  override setup(): void {
    const context = inject(Context);
    const loop = inject(AgentLoop);
    const cwdService = inject(CwdService);
    const catalog = inject(SessionCatalog);
    const interaction = optionalInject(SessionInteractionService);
    const toolCall = optionalInject(ToolCallService);
    const slashCommands = optionalInject(SlashCommandRegistry);

    const runtime = new AcpSessionRuntime({
      presetId: this.id,
      sessionId: context.id,
      command: this.command,
      args: this.args ?? [],
      env: this.env,
      cwd: this.cwd ?? cwdService.cwd,
      permissionMode: this.permissionMode ?? "ask",
      catalog,
      interaction,
      toolCall,
      slashCommands,
      getModelId: () => catalog.get(context.id)?.modelId,
      getReasoning: () => {
        const summary = catalog.get(context.id);
        const modelId = summary?.modelId ?? this.#defaultModelId.value;
        if (!modelId) return undefined;
        return SessionMeta.deserialize(summary?.meta).get(ChatReasoningField)?.[modelId];
      },
      getModeId: () => SessionMeta.deserialize(catalog.get(context.id)?.meta).get(AcpModeField),
      onCapabilities: (caps) => this.#updateCapabilities(caps),
      onTitle: (title) => {
        if (title.trim()) catalog.rename(context.id, title.trim());
      },
    });
    onScopeDispose(() => runtime.dispose());

    loop.hooks.shouldSend.use(() => {
      // Only send if there is a non-supplementary UserMessage after the last AssistantMessage.
      let hasUserAfterAssistant = false;
      for (const msg of context.pending) {
        if (msg instanceof AssistantMessage) {
          hasUserAfterAssistant = false;
        } else if (msg instanceof UserMessage && msg.meta.get(SupplementaryField) !== true) {
          hasUserAfterAssistant = true;
        }
      }
      return hasUserAfterAssistant;
    });

    loop.hooks.stream.use((request) => runtime.streamPrompt(request));

    loop.hooks.handleOutput.use(async ({ response }, next) => {
      const results = runtime.collectToolResults(response.message);
      if (results.length > 0) {
        context.pending.push(...results);
      }
      await next();
    });
  }
}

export function useAcpAgentPreset(options: AcpAgentPresetOptions): void {
  const displayName = options.name.endsWith("(ACP)") ? options.name : `${options.name} (ACP)`;
  inject(AgentPresetRegistry).usePreset(
    AcpAgentPreset.create({
      id: options.id,
      name: displayName,
      description: options.description ?? `ACP agent (${options.command})`,
      icon: options.icon ?? acpIcon,
      modelManaged: true,
      command: options.command,
      args: options.args,
      env: options.env,
      cwd: options.cwd,
      permissionMode: options.permissionMode,
    }),
  );
}

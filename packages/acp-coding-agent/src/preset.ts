import { AgentLoop, commitInFlightDraft } from "@harness/agent-loop";
import {
  AgentPreset,
  type AgentPresetIcon,
  type AgentPresetMode,
  type AgentPresetModel,
  type AgentPresetId,
} from "@harness/agent-preset";
import { brand } from "@harness/brand";
import { Context } from "@harness/context";
import { CwdService } from "@harness/cwd";
import { createDescriptor, CurrentScope, inject, optionalInject, useServices, type Scope } from "@harness/di";
import {
  type LlmStream,
} from "@harness/llm";
import {
  LlmModelInfo,
  ModelContextWindowField,
  ModelInputModalitiesField,
  ModelMaxTokensField,
  ModelOptions,
  ModelOutputModalitiesField,
  ModelService,
  type ModelId,
  type ModelServiceRequest,
  type ModelProviderId,
} from "@harness/model";
import { ModelProvider } from "@harness/model-provider";
import {
  ModelSelectionService,
  ReasoningCapabilityField,
  ReasoningField,
  sessionModelIdField,
  SessionModelOptionsField,
} from "@harness/model-selection";
import { AcpModeField } from "./types.ts";
import { SessionDigestService, SessionDigestStore } from "@harness/session-digest";
import { SessionStorageHost } from "@harness/session-storage";
import { SessionManager } from "@harness/session-manager";
import type { SessionId } from "@harness/session-manager/types";
import { sessionTitleField, sessionTitleSourceField } from "@harness/session-title/types";
import { SlashCommandRegistry } from "@harness/slash-commands";
import { ToolCallService } from "@harness/tool-call";
import { SessionInteractionService } from "@harness/user-interaction";
import { ExtensibleFields, variant } from "@harness/variants";
import { onScopeDispose, shallowRef } from "reactivity";
import { acpIcon } from "./icon.ts";
import {
  AcpSessionRuntime,
  probeAcpModels,
  type AcpSessionCapabilities,
} from "@harness/acp-runtime";

export interface AcpAgentPresetOptions {
  readonly id: AgentPresetId;
  readonly name: string;
  readonly description?: string;
  readonly icon?: AgentPresetIcon;
  readonly command: string;
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly cwd?: string;
  readonly permissionMode?: "ask" | "auto";
}

function toAcpLlmModel(model: AgentPresetModel): LlmModelInfo {
  const info = LlmModelInfo.create({
    id: brand<ModelId>(model.id),
    provider: brand<ModelProviderId>(model.provider),
    name: model.name,
  })
    .set(ModelInputModalitiesField, [])
    .set(ModelOutputModalitiesField, [])
    .set(ModelContextWindowField, model.contextWindow ?? 0)
    .set(ModelMaxTokensField, 0);
  if (model.reasoning !== undefined || model.defaultReasoning !== undefined) {
    info.set(ReasoningCapabilityField, {
      supported: model.reasoning ?? false,
      default: model.defaultReasoning,
    });
  }
  return info;
}

class AcpModelService extends ModelService {
  readonly #runtime: AcpSessionRuntime;
  readonly #readModel: () => LlmModelInfo | undefined;

  constructor(runtime: AcpSessionRuntime, readModel: () => LlmModelInfo | undefined) {
    super();
    this.#runtime = runtime;
    this.#readModel = readModel;
  }

  override get model(): LlmModelInfo | undefined {
    return this.#readModel();
  }

  override stream(request: ModelServiceRequest): LlmStream {
    return this.#runtime.streamPrompt(request);
  }
}

class AcpModelProvider extends ModelProvider {
  readonly #readModels: () => readonly LlmModelInfo[];

  constructor(readModels: () => readonly LlmModelInfo[]) {
    super();
    this.#readModels = readModels;
  }

  override get models(): readonly LlmModelInfo[] {
    return this.#readModels();
  }

  override setupModel(_modelId: ModelId): void {}
}

class AcpModelSelectionService extends ModelSelectionService {
  private readonly readModels: () => readonly LlmModelInfo[];
  private readonly triggerProbe: () => void;
  private readonly owner = inject(CurrentScope);
  private readonly runtime = inject(AcpSessionRuntime);
  #acpScope: Scope | undefined;
  #disposed = false;

  constructor(readModels: () => readonly LlmModelInfo[], triggerProbe: () => void) {
    super();
    this.readModels = readModels;
    this.triggerProbe = triggerProbe;
    onScopeDispose(() => {
      this.#disposed = true;
      this.runtime.dispose();
    });
  }

  override ensureModels(): void {
    if (!this.#disposed) this.triggerProbe();
  }

  override get models(): readonly LlmModelInfo[] {
    return this.readModels();
  }

  override get modelScope(): Scope | undefined {
    if (this.#disposed) return undefined;
    if (this.#acpScope === undefined || this.#acpScope.isDisposed) {
      const child = this.owner.createChild({ id: "acp-model" });
      child.provide(ModelOptions);
      child.provide(ModelProvider, createDescriptor(AcpModelProvider, this.readModels));
      child.provide(
        ModelService,
        createDescriptor(AcpModelService, this.runtime, () => this.model),
      );
      this.#acpScope = child;
    }
    return this.#acpScope;
  }

  override stream(request: ModelServiceRequest): LlmStream {
    const scope = this.modelScope;
    if (scope === undefined) {
      throw new Error("ACP session is disposed");
    }
    return scope.get(ModelService).stream(request);
  }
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

  #ensureProbed(cwd: string): void {
    if (this.#probed || this.#models.value) return;
    this.#probed = true;
    void probeAcpModels({
      command: this.command,
      args: this.args ?? [],
      env: this.env,
      cwd,
    })
      .then((caps) => this.#updateCapabilities(caps))
      .catch(() => {});
  }

  override prepare(): void {
    const scope = inject(CurrentScope);
    const sessionId = optionalInject(SessionDigestService)?.id ?? brand<SessionId>(scope.id);
    const cwd = this.cwd ?? inject(CwdService).cwd;
    const sessions = inject(SessionManager);
    const digestStore = optionalInject(SessionDigestStore);
    const storageHost = optionalInject(SessionStorageHost);
    const interaction = optionalInject(SessionInteractionService);
    const toolCall = optionalInject(ToolCallService);
    const slashCommands = optionalInject(SlashCommandRegistry);

    let selection: ModelSelectionService | undefined;

    useServices([
      [
        ModelSelectionService,
        createDescriptor(
          AcpModelSelectionService,
          () => (this.#models.value ?? []).map(toAcpLlmModel),
          () => this.#ensureProbed(cwd),
        ),
      ],
      createDescriptor(AcpSessionRuntime, {
        presetId: this.id,
        sessionId,
        command: this.command,
        args: this.args ?? [],
        env: this.env,
        cwd,
        permissionMode: this.permissionMode ?? "ask",
        sessions,
        storageHost,
        interaction,
        toolCall,
        slashCommands,
        getModelId: () =>
          selection?.current ||
          digestStore?.digests.get(sessionId)?.get(sessionModelIdField),
        getReasoning: () => {
          const reasoning = selection?.modelScope?.getOptional(ExtensibleFields)?.get(ReasoningField);
          if (reasoning !== undefined) return reasoning;
          const digest = digestStore?.digests.get(sessionId);
          const modelId =
            selection?.current ||
            digest?.get(sessionModelIdField) ||
            (this.#defaultModelId.value !== undefined
              ? brand<ModelId>(this.#defaultModelId.value)
              : undefined);
          if (!modelId) return undefined;
          return digest?.get(SessionModelOptionsField)?.[modelId]?.reasoning as
            | boolean
            | string
            | undefined;
        },
        getModeId: () => digestStore?.digests.get(sessionId)?.get(AcpModeField),
        onCapabilities: (caps) => this.#updateCapabilities(caps),
        onTitle: (title) => {
          const trimmed = title.trim();
          if (trimmed && digestStore) {
            const digest = digestStore.get(sessionId);
            digest.set(sessionTitleField, trimmed);
            digest.set(sessionTitleSourceField, "custom");
          }
        },
      }),
    ]);
    selection = inject(ModelSelectionService);
  }

  override setup(): void {
    const context = inject(Context);
    const loop = inject(AgentLoop);
    const runtime = inject(AcpSessionRuntime);

    loop.hooks.handleOutput.use(async ({ response }, next) => {
      // The ACP agent already consumed its tool results, so they must not trigger another request.
      commitInFlightDraft(context, runtime.collectToolResults(response.message, false));
      await next();
    });
  }
}

export function createAcpAgentPreset(options: AcpAgentPresetOptions): AcpAgentPreset {
  const displayName = options.name.endsWith("(ACP)") ? options.name : `${options.name} (ACP)`;
  return AcpAgentPreset.create({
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
  });
}

import { AgentLoop, commitInFlightDraft } from "@harness/agent-loop";
import {
  AgentPreset,
  type AgentPresetIcon,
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
import { SessionManager } from "@harness/session-manager";
import type { SessionId } from "@harness/session-manager/types";
import { sessionTitleField, sessionTitleSourceField } from "@harness/session-title/types";
import { ExtensibleFields, variant } from "@harness/variants";
import { onScopeDispose, shallowRef } from "reactivity";
import { acpIcon } from "./icon.ts";
import {
  AcpSessionRuntime,
  probeAcpModels,
  type AcpSessionCapabilities,
} from "@harness/acp-runtime";

export interface AcpPresetModel {
  readonly id: string;
  readonly name: string;
  readonly provider: string;
  readonly reasoning?: boolean | readonly string[];
  readonly defaultReasoning?: boolean | string;
  readonly contextWindow?: number;
}

export interface AcpPresetMode {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
}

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

function toAcpLlmModel(model: AcpPresetModel): LlmModelInfo {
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

  constructor(private readonly runtime: AcpSessionRuntime, private readonly readModel: () => LlmModelInfo | undefined) {
    super();
  }

  override get model(): LlmModelInfo | undefined {
    return this.readModel();
  }

  override stream(request: ModelServiceRequest): LlmStream {
    return this.runtime.streamPrompt(request);
  }
}

class AcpModelProvider extends ModelProvider {

  constructor(private readonly readModels: () => readonly LlmModelInfo[]) {
    super();
  }

  override get models(): readonly LlmModelInfo[] {
    return this.readModels();
  }

  override setupModel(_modelId: ModelId): void {}
}

const ACP_MANAGED_MODEL_ID = brand<ModelId>("acp:agent-managed");

function createAcpManagedModel(providerId: AgentPresetId): LlmModelInfo {
  return LlmModelInfo.create({
    id: ACP_MANAGED_MODEL_ID,
    provider: brand<ModelProviderId>(providerId),
    name: "Agent-managed",
  })
    .set(ModelInputModalitiesField, [])
    .set(ModelOutputModalitiesField, [])
    .set(ModelContextWindowField, 0)
    .set(ModelMaxTokensField, 0);
}

class AcpModelSelectionService extends ModelSelectionService {
  private readonly owner = inject(CurrentScope);
  private readonly runtime = inject(AcpSessionRuntime);
  private acpScope: Scope | undefined;
  private disposed = false;

  constructor(private readonly readModels: () => readonly LlmModelInfo[], private readonly triggerProbe: () => void) {
    super();
    onScopeDispose(() => {
      this.disposed = true;
      this.acpScope?.dispose();
      this.runtime.dispose();
    });
  }

  override ensureModels(): void {
    if (!this.disposed) this.triggerProbe();
  }

  override get models(): readonly LlmModelInfo[] {
    return this.readModels();
  }

  override get modelScope(): Scope | undefined {
    if (this.disposed) return undefined;
    if (this.acpScope === undefined || this.acpScope.isDisposed) {
      const child = this.owner.createChild({ id: "acp-model" });
      child.provide(ModelOptions);
      child.provide(ModelProvider, createDescriptor(AcpModelProvider, this.readModels));
      child.provide(
        ModelService,
        createDescriptor(AcpModelService, this.runtime, () => this.model),
      );
      this.acpScope = child;
    }
    return this.acpScope;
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
  declare readonly name: string;
  declare readonly description: string;
  declare readonly icon: AgentPresetIcon;
  declare readonly command: string;
  declare readonly args?: readonly string[];
  declare readonly env?: Readonly<Record<string, string>>;
  declare readonly cwd?: string;
  declare readonly permissionMode?: "ask" | "auto";

  private readonly _models = shallowRef<readonly AcpPresetModel[] | undefined>(undefined);
  private readonly _defaultModelId = shallowRef<string | undefined>(undefined);
  private readonly _modes = shallowRef<readonly AcpPresetMode[] | undefined>(undefined);
  private readonly _defaultModeId = shallowRef<string | undefined>(undefined);
  private probed = false;

  get models(): readonly AcpPresetModel[] | undefined {
    return this._models.value;
  }

  get defaultModelId(): ModelId | undefined {
    return this._defaultModelId.value !== undefined
      ? brand<ModelId>(this._defaultModelId.value)
      : undefined;
  }

  get modes(): readonly AcpPresetMode[] | undefined {
    return this._modes.value;
  }

  get defaultModeId(): string | undefined {
    return this._defaultModeId.value;
  }

  private updateCapabilities(caps: AcpSessionCapabilities): void {
    if (caps.models.length > 0) {
      this._models.value = caps.models.map((m) => ({
        id: m.id,
        name: m.name,
        provider: this.id,
        reasoning: m.reasoning,
        defaultReasoning: m.defaultReasoning,
        contextWindow: caps.contextWindow,
      }));
    }
    if (caps.currentModelId) {
      this._defaultModelId.value = caps.currentModelId;
    }
    if (caps.modes.length > 0) {
      this._modes.value = caps.modes;
    }
    if (caps.currentModeId) {
      this._defaultModeId.value = caps.currentModeId;
    }
  }

  private ensureProbed(cwd: string): void {
    if (this.probed || this._models.value) return;
    this.probed = true;
    void probeAcpModels({
      command: this.command,
      args: this.args ?? [],
      env: this.env,
      cwd,
    })
      .then((caps) => this.updateCapabilities(caps))
      .catch(() => {});
  }

  override prepare(): void {
    const scope = inject(CurrentScope);
    const sessionId = optionalInject(SessionDigestService)?.id ?? brand<SessionId>(scope.id);
    const cwd = this.cwd ?? inject(CwdService).cwd;
    const sessions = inject(SessionManager);
    const digestStore = optionalInject(SessionDigestStore);

    useServices([
      createDescriptor(AcpSessionRuntime, {
        presetId: this.id,
        sessionId,
        command: this.command,
        args: this.args ?? [],
        env: this.env,
        cwd,
        permissionMode: this.permissionMode ?? "ask",
        getModelId: () => {
          const id =
            sessions.sessions.get(sessionId)?.scope.getOptional(ModelSelectionService)?.current ||
            digestStore?.digests.get(sessionId)?.get(sessionModelIdField);
          return id === ACP_MANAGED_MODEL_ID ? undefined : id;
        },
        getReasoning: () => {
          const selection = sessions.sessions.get(sessionId)?.scope.getOptional(ModelSelectionService);
          const reasoning = selection?.modelScope?.getOptional(ExtensibleFields)?.get(ReasoningField);
          if (reasoning !== undefined) return reasoning;
          const digest = digestStore?.digests.get(sessionId);
          const modelId =
            selection?.current ||
            digest?.get(sessionModelIdField) ||
            (this._defaultModelId.value !== undefined
              ? brand<ModelId>(this._defaultModelId.value)
              : undefined);
          if (!modelId) return undefined;
          return digest?.get(SessionModelOptionsField)?.reasoning as
            | boolean
            | string
            | undefined;
        },
        getModeId: () => digestStore?.digests.get(sessionId)?.get(AcpModeField),
        onCapabilities: (caps) => this.updateCapabilities(caps),
        onTitle: (title) => {
          const trimmed = title.trim();
          if (trimmed && digestStore) {
            const digest = digestStore.get(sessionId);
            digest.set(sessionTitleField, trimmed);
            digest.set(sessionTitleSourceField, "custom");
          }
        },
      }),
      [
        ModelSelectionService,
        createDescriptor(
          AcpModelSelectionService,
          () => {
            const list = (this._models.value ?? []).map(toAcpLlmModel);
            if (list.length === 0) return [createAcpManagedModel(this.id)];
            const defaultId = this._defaultModelId.value;
            if (!defaultId) return list;
            const idx = list.findIndex((m) => m.id === defaultId);
            return idx > 0 ? [list[idx]!, ...list.slice(0, idx), ...list.slice(idx + 1)] : list;
          },
          () => this.ensureProbed(cwd),
        ),
      ],
    ]);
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
    command: options.command,
    args: options.args,
    env: options.env,
    cwd: options.cwd,
    permissionMode: options.permissionMode,
  });
}

import { brand } from "@harness/brand";
import { CurrentScope, inject, optionalInject, type Scope } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import type { LlmStream } from "@harness/llm";
import {
  LlmModelInfo,
  Modality,
  ModelCapabilitiesField,
  ModelContextWindowField,
  ModelFreeformSyntaxesField,
  ModelInputModalitiesField,
  ModelMaxTokensField,
  ModelOptions,
  ModelService,
  ModelSupportsToolCallsField,
  type ModelId,
  type ModelServiceRequest,
} from "@harness/model";
import { ModelProviderManager } from "@harness/model-provider";
import { SessionDigestService, SessionDigestStore } from "@harness/session-digest";
import { sessionParentIdField } from "@harness/session-digest/types";
import type { SessionId } from "@harness/session-manager/types";
import { computed, onScopeDispose, shallowRef, type ShallowRef } from "reactivity";
import { z } from "zod";
import { RecentModelsService } from "./recent.ts";
import {
  type ChatModel,
  type ChatModelCapability,
  type ChatModelOption,
} from "./types.ts";

export {
  RecentModelsService,
  sortModelsByRecent,
  type RecentModelRef,
} from "./recent.ts";

export {
  DefaultModelOptionsField,
  ModelSelectionConfigureSchema,
  sessionModelIdField,
  SessionModelOptionsField,
  type ChatModel,
  type ChatModelCapability,
  type ChatModelOption,
  type ModelOptionValue,
  type ModelSelectionConfigureOptions,
} from "./types.ts";

export const ReasoningField = ModelOptions.defineField(
  "core:model-selection:reasoning",
  z.union([z.boolean(), z.string()]),
);

export const ReasoningCapabilityField = LlmModelInfo.defineField(
  "core:model-selection:reasoning-capability",
  z.object({
    supported: z.union([z.boolean(), z.array(z.string()).readonly()]),
    default: z.union([z.boolean(), z.string()]).optional(),
  }),
);

export function toChatModel(model: LlmModelInfo): ChatModel {
  const { id, name, provider } = model;
  const contextWindow = model.get(ModelContextWindowField) ?? 0;
  const maxTokens = model.get(ModelMaxTokensField) ?? 0;
  const capabilities = new Map<string, ChatModelCapability>();
  const options: ChatModelOption[] = [];

  const reasoningCap = model.get(ReasoningCapabilityField);
  if (reasoningCap?.supported === true) {
    options.push({ key: "reasoning", label: "Reasoning", default: reasoningCap.default });
    capabilities.set("reasoning", { id: "reasoning", label: "Reasoning" });
  } else if (Array.isArray(reasoningCap?.supported) && reasoningCap.supported.length > 0) {
    options.push({
      key: "reasoning",
      label: "Reasoning",
      values: reasoningCap.supported,
      default: reasoningCap.default,
    });
    capabilities.set("reasoning", { id: "reasoning", label: "Reasoning" });
  }

  const supportsToolCalls =
    model.get(ModelSupportsToolCallsField) ??
    Boolean(model.get(ModelFreeformSyntaxesField)?.length);
  if (supportsToolCalls) {
    capabilities.set("tools", { id: "tools", label: "Tool calling" });
  }
  for (const modality of model.get(ModelInputModalitiesField) ?? []) {
    const { label, icon } = modality;
    if (label === undefined) continue;
    const capabilityId = Modality.getVariantChain(modality).at(-1);
    if (capabilityId) capabilities.set(capabilityId, { id: capabilityId, label, icon });
  }
  for (const capability of model.get(ModelCapabilitiesField) ?? []) {
    capabilities.set(capability.id, capability);
  }
  return {
    id,
    name,
    provider,
    contextWindow,
    maxTokens,
    capabilities: [...capabilities.values()],
    ...(options.length > 0 ? { options } : {}),
  };
}

// Extensible: hooks are effect-scoped.
export interface ModelSelectionHooks {
  // Wraps each request sent through stream(); handlers may observe the request and its result.
  readonly stream: HookSlot<ModelServiceRequest, LlmStream>;
}

export class ModelSelectionService {
  readonly hooks: ModelSelectionHooks = {
    stream: new HookSlot(),
  };

  private readonly _current: ShallowRef<ModelId | null> = shallowRef(null);
  private readonly providers = inject(ModelProviderManager);
  private readonly sessionDigest = optionalInject(SessionDigestService);
  private readonly digestStore = optionalInject(SessionDigestStore);
  private readonly recentModels = optionalInject(RecentModelsService);
  private readonly _models = computed(() => this.providers.models);
  private readonly _model = computed(() => {
    const id = this._current.value;
    return id ? this.models.find((candidate) => candidate.id === id) : undefined;
  });
  private readonly scopes = new Map<ModelId, Scope>();
  private readonly _modelScope = computed(() => {
    const id = this._current.value;
    if (!id) return undefined;
    const cached = this.scopes.get(id);
    if (cached !== undefined && !cached.isDisposed) {
      return cached;
    }
    const created = this.providers.createModelScope(id);
    if (created !== undefined) {
      this.scopes.set(id, created);
      created.onDispose(() => {
        if (this.scopes.get(id) === created) {
          this.scopes.delete(id);
        }
      });
    }
    return created;
  });

  constructor() {
    onScopeDispose(() => {
      for (const scope of this.scopes.values()) {
        if (!scope.isDisposed) scope.dispose();
      }
      this.scopes.clear();
    });
  }

  get models(): readonly LlmModelInfo[] {
    return this._models.value;
  }

  ensureModels(): void {}

  get current(): ModelId | null {
    return this._current.value;
  }

  get model(): LlmModelInfo | undefined {
    return this._model.value;
  }

  get modelScope(): Scope | undefined {
    return this._modelScope.value;
  }

  select(modelId: ModelId | null): void {
    this._current.value = modelId;
  }

  markUsed(): void {
    const current = this.model;
    if (current === undefined || this.recentModels === undefined) return;
    const sessionId = this.resolveSessionId();
    if (
      sessionId !== undefined &&
      this.digestStore?.digests.get(brand<SessionId>(sessionId))?.get(sessionParentIdField) !==
        undefined
    ) {
      return;
    }
    this.recentModels.record({ provider: current.provider, id: current.id });
  }

  stream(request: ModelServiceRequest): LlmStream {
    const scope = this.modelScope;
    if (this.current === null || scope === undefined) {
      throw new Error(
        this.current === null ? "no model selected" : `unknown model '${this.current}'`,
      );
    }
    const sessionId = this.resolveSessionId(request.sessionId);
    const resolved =
      sessionId !== undefined && request.sessionId === undefined ? { ...request, sessionId } : request;
    const service = scope.get(ModelService);
    return this.hooks.stream.run(resolved, (input) => service.stream(input));
  }

  private resolveSessionId(explicitSessionId?: string): string | undefined {
    return explicitSessionId ?? this.sessionDigest?.id;
  }
}

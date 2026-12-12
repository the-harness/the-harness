import { brand } from "@harness/brand";
import { ExtensibleFields } from "@harness/variants";
import {
  createDescriptor,
  CurrentScope,
  inject,
  optionalInject,
  type Scope,
} from "@harness/di";
import {
  AssistantMessage,
  DeveloperMessage,
  extractText,
  MessageMeta,
  SystemMessage,
  TextBlock,
  ToolCallBlock,
  ToolResultMessage,
  UserMessage,
  type LlmStream,
  type Message,
} from "@harness/llm";
import {
  LlmModelInfo,
  ModelOptions,
  ModelService,
  type ModelId,
  type ModelRequest,
  type ModelServiceRequest,
  type ModelProviderId,
} from "@harness/model";
import {
  computed,
  shallowReactive,
  type ComputedRef,
  type ShallowReactive,
} from "reactivity";
import { z } from "zod";

export type { ModelRequest, ModelServiceRequest } from "@harness/model";

export const ModelSystemPromptUpdateField = LlmModelInfo.defineField(
  "core:model-provider:system-prompt-update",
  z.enum(["in-history", "leading-only"]),
);

export abstract class ModelProvider {
  abstract readonly models: readonly LlmModelInfo[];
  abstract setupModel(modelId: ModelId): void;

  canSend(messages: readonly Message[]): boolean {
    const unresolvedToolCalls = new Set<string>();
    let hasInput = false;

    for (const msg of messages) {
      if (msg instanceof AssistantMessage) {
        for (const block of msg.content) {
          if (block instanceof ToolCallBlock) {
            unresolvedToolCalls.add(block.id);
          }
        }
      } else if (msg instanceof ToolResultMessage) {
        unresolvedToolCalls.delete(msg.toolCallId);
        hasInput = true;
      } else if (
        msg instanceof UserMessage ||
        msg instanceof DeveloperMessage ||
        msg.meta.get(TriggerTurnField) === true
      ) {
        hasInput = true;
      }
    }

    return hasInput && unresolvedToolCalls.size === 0;
  }
}

export interface ModelServiceFactory {
  readonly models: readonly LlmModelInfo[];
  stream(request: ModelRequest): LlmStream;
}

function mergeModelOptions(
  scoped: ModelOptions | undefined,
  override: ModelOptions | undefined,
): ModelOptions | undefined {
  if (scoped === undefined) return override;
  if (override === undefined) return scoped;
  return new ModelOptions({
    ...ModelOptions.serialize(scoped),
    ...ModelOptions.serialize(override),
  });
}

export class DelegatingModelService extends ModelService {
  readonly #modelId: ModelId;
  readonly #factory: ModelServiceFactory;
  readonly #scopedOptions = optionalInject(ExtensibleFields);

  constructor(modelId: ModelId, factory: ModelServiceFactory) {
    super();
    this.#modelId = modelId;
    this.#factory = factory;
  }

  override get model(): LlmModelInfo | undefined {
    return this.#factory.models.find((candidate) => candidate.id === this.#modelId);
  }

  override stream(request: ModelServiceRequest): LlmStream {
    const info = this.model;
    if (info === undefined) {
      throw new Error(`unknown model '${this.#modelId}'`);
    }
    const options = mergeModelOptions(this.#scopedOptions, request.options);
    return this.#factory.stream(
      projectSystemPrompt(
        { ...request, options, model: this.#modelId },
        info.get(ModelSystemPromptUpdateField) === "in-history",
      ),
    );
  }
}

interface CachedModelScope {
  readonly scope: Scope;
  readonly provider: ModelProvider;
}

export class ModelProviderManager {
  readonly #providers = shallowReactive(new Map<ModelProviderId, Scope>());

  protected readonly currentScope = inject(CurrentScope);
  protected nextProviderIndex = 0;
  readonly #modelScopes = new Map<Scope, Map<ModelId, CachedModelScope>>();

  get providers(): ShallowReactive<ReadonlyMap<ModelProviderId, Scope>> {
    return this.#providers;
  }

  protected readonly allModels: ComputedRef<readonly LlmModelInfo[]> = computed(() => {
    const out: LlmModelInfo[] = [];
    for (const [providerId] of this.#providers) {
      const scoped = this.getScopedProvider(providerId);
      if (scoped !== undefined) {
        out.push(...scoped.models);
      }
    }
    return out;
  });

  get models(): readonly LlmModelInfo[] {
    return this.allModels.value;
  }

  createProviderScope(id: ModelProviderId = this.nextGeneratedId()): Scope {
    if (this.#providers.has(id)) {
      throw new Error(`provider '${id}' already exists`);
    }

    const child = this.currentScope.createChild({ id });
    this.#providers.set(id, child);
    child.onDispose(() => {
      if (this.#providers.get(id) === child) {
        this.#providers.delete(id);
      }
    });

    return child;
  }

  protected getScopedProvider(providerId: ModelProviderId): ModelProvider | undefined {
    const scope = this.#providers.get(providerId);
    if (scope === undefined || scope.isDisposed) {
      return undefined;
    }
    const provider = scope.getOptional(ModelProvider);
    return provider instanceof ModelProvider ? provider : undefined;
  }

  createModelScope(modelId: ModelId): Scope | undefined {
    const model = this.models.find((candidate) => candidate.id === modelId);
    if (model === undefined) {
      return undefined;
    }
    const scoped = this.getScopedProvider(model.provider);
    if (scoped === undefined) {
      return undefined;
    }
    const parentScope = this.#providers.get(model.provider) ?? this.currentScope;
    if (parentScope.isDisposed) {
      return undefined;
    }

    const child = parentScope.createChild();
    if (parentScope.getOptional(ModelProvider) !== scoped) {
      child.provide(ModelProvider, scoped);
    }
    child.provide(ModelOptions);
    child.setup(() => scoped.setupModel(modelId));
    return child;
  }

  getModelScope(modelId: ModelId): Scope | undefined {
    return this.resolveModelScope(modelId);
  }

  protected resolveModelScope(modelId: ModelId): Scope | undefined {
    const model = this.models.find((candidate) => candidate.id === modelId);
    if (model === undefined) {
      return undefined;
    }
    const scoped = this.getScopedProvider(model.provider);
    if (scoped === undefined) {
      return undefined;
    }
    const providerScope = this.#providers.get(model.provider);
    const parentScope = providerScope ?? this.currentScope;
    if (parentScope.isDisposed) {
      return undefined;
    }

    let cache = this.#modelScopes.get(parentScope);
    if (cache === undefined) {
      cache = new Map();
      this.#modelScopes.set(parentScope, cache);
      providerScope?.onDispose(() => {
        this.#modelScopes.delete(parentScope);
      });
    }

    const cached = cache.get(modelId);
    if (cached !== undefined && !cached.scope.isDisposed && cached.provider === scoped) {
      return cached.scope;
    }
    if (cached !== undefined && !cached.scope.isDisposed) {
      cached.scope.dispose();
    }

    const child = parentScope.createChild({ id: modelId });
    if (parentScope.getOptional(ModelProvider) !== scoped) {
      child.provide(ModelProvider, scoped);
    }
    child.setup(() => scoped.setupModel(modelId));
    cache.set(modelId, { scope: child, provider: scoped });
    return child;
  }

  protected nextGeneratedId(): ModelProviderId {
    let id = brand<ModelProviderId>(`provider-${++this.nextProviderIndex}`);
    while (this.#providers.has(id)) {
      id = brand<ModelProviderId>(`provider-${++this.nextProviderIndex}`);
    }
    return id;
  }
}

export const TriggerTurnField = MessageMeta.defineField(
  "core:model-provider:trigger-turn",
  z.boolean(),
);

function updateSection(
  sections: Map<string, SystemMessage>,
  sectionId: string,
  message: SystemMessage,
): void {
  if (message.content.length === 0) {
    sections.delete(sectionId);
  } else {
    sections.set(sectionId, message);
  }
}

export function projectSystemPrompt(
  request: ModelRequest,
  inHistory: boolean,
): ModelRequest {
  const base = [
    request.systemPrompt,
    ...request.messages.flatMap((message) =>
      message instanceof SystemMessage && message.sectionId === undefined
        ? [extractText(message.content)]
        : [],
    ),
  ]
    .filter(Boolean)
    .join("\n\n");
  const sections = new Map<string, SystemMessage>();
  const messages: Message[] = [];
  const render = () =>
    [base, ...Array.from(sections.values(), (section) => extractText(section.content))]
      .filter(Boolean)
      .join("\n\n");
  let leading = base;
  let effective = base;

  for (const message of request.messages) {
    if (!(message instanceof SystemMessage)) {
      messages.push(message);
      continue;
    }

    if (message.sectionId === undefined) continue;
    updateSection(sections, message.sectionId, message);
    if (!inHistory) continue;
    const next = render();
    if (next === effective) continue;
    effective = next;
    if (messages.length === 0) {
      leading = next;
    } else {
      messages.push(
        SystemMessage.create({
          id: message.id,
          content: next ? [TextBlock.create({ text: next })] : [],
        }),
      );
    }
  }

  const systemPrompt = inHistory ? leading : render();
  return { ...request, systemPrompt: systemPrompt || undefined, messages };
}

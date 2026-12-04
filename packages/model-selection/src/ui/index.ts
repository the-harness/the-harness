import { UiAgentPresetService } from "@harness/agent-preset/ui";
import {
  ChatReasoningField,
  type ChatModel,
  type ChatReasoning,
} from "@harness/chat-session/types";
import { ChatModelsStateSyncContract, ChatRpcContract } from "@harness/chat-session/contract";
import { createDescriptor, CurrentScope, inject, optionalInject, type Scope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { scopedTransport, Transport } from "@harness/transport";
import { UiSessionsService } from "@harness/ui-sessions";
import { CrossTabSync, UiStorageService } from "@harness/ui-storage";
import { watch as watchReactivity } from "reactivity";
import {
  computed,
  onScopeDispose,
  type ComputedRef,
  type ShallowRef,
  shallowRef,
  watch,
  type WritableComputedRef,
} from "vue";
import { z } from "zod";

export { ChatReasoningField };

export interface SessionModelSelection {
  readonly models: ComputedRef<readonly ChatModel[]>;
  readonly selectedModel: ComputedRef<ChatModel | undefined>;
  readonly model: WritableComputedRef<string>;
  readonly reasoning: WritableComputedRef<ChatReasoning | undefined>;
  refreshModels(): Promise<void>;
  ensureModels(): Promise<void>;
}

export class UiModelSelectionService {
  readonly models: ComputedRef<readonly ChatModel[]>;
  readonly selectedModel: ComputedRef<ChatModel | undefined>;
  readonly model: WritableComputedRef<string>;

  private readonly currentScope = inject(CurrentScope);
  private readonly agentPresets = optionalInject(UiAgentPresetService);
  private readonly sessions = inject(UiSessionsService);
  private readonly storage = inject(UiStorageService);
  private readonly transport = inject(Transport);
  private readonly stateSync = optionalInject(StateSyncClientService);
  private readonly modelRevision = this.stateSync?.use(ChatModelsStateSyncContract).revision;
  private readonly chatRpc = inject(RpcClientService).use(ChatRpcContract);
  private readonly modelList: ShallowRef<readonly ChatModel[]> = shallowRef([]);
  private pendingModels: Promise<void> = Promise.resolve();
  private readonly sessionCache = new Map<
    string,
    { readonly scope: Scope; readonly selection: SessionModelSelection }
  >();
  private readonly prefs = this.storage.use(
    "core:model-selection:prefs",
    {
      model: z.string().default(""),
      presetModels: z.record(z.string(), z.string()).default({}),
    },
    new CrossTabSync(),
  );

  constructor() {
    this.models = computed(() => this.modelList.value);
    watchReactivity(() => this.modelRevision?.value, () => void this.refreshModels());
    this.selectedModel = computed(() => {
      const list = this.models.value;
      return list.find((item) => item.id === this.prefs.model) ?? list[0];
    });
    this.model = computed({
      get: () => this.selectedModel.value?.id ?? "",
      set: (next: string) => {
        this.prefs.model = next;
      },
    });

    this.sessions.hooks.remove.use((id, next) => {
      this.disposeSession(id);
      next();
    });

    onScopeDispose(() => {
      for (const id of [...this.sessionCache.keys()]) {
        this.disposeSession(id);
      }
    });

    void this.refreshModels();
  }

  refreshModels(): Promise<void> {
    if (this.chatRpc === undefined) return Promise.resolve();
    const request: Promise<void> = this.chatRpc.listModels()
      .catch(() => undefined)
      .then((models) => {
        if (request !== this.pendingModels) return this.pendingModels;
        if (models) this.modelList.value = models;
      });
    this.pendingModels = request;
    return request;
  }

  async ensureModels(): Promise<void> {
    if (this.selectedModel.value === undefined) await this.pendingModels;
  }

  forSession(sessionId: string): SessionModelSelection {
    const cached = this.sessionCache.get(sessionId);
    if (cached) return cached.selection;

    const scope = this.currentScope.createChild({ id: `model-selection:${sessionId}` });
    scope.provide(Transport, scopedTransport(sessionId, this.transport));
    scope.provide(RpcClientService, createDescriptor(RpcClientService));
    if (this.stateSync !== undefined) {
      scope.provide(StateSyncClientService, createDescriptor(StateSyncClientService));
    }

    const sessionModels: ShallowRef<readonly ChatModel[]> = shallowRef([]);
    let sessionModelRequest = 0;
    let pendingRefresh: Promise<void> = Promise.resolve();

    const presetSelection = this.agentPresets?.forSession(sessionId);
    const selectedPreset = computed(() => presetSelection?.selectedPreset.value);
    const session = () => this.sessions.sessions.value.find((item) => item.id === sessionId);

    const { rpc, refreshModels } = scope.run(() => {
      const rpc = scope.get(RpcClientService).use(ChatRpcContract);
      const revision = optionalInject(StateSyncClientService)?.use(
        ChatModelsStateSyncContract,
      ).revision;

      const refreshModels = async (): Promise<void> => {
        const request = ++sessionModelRequest;
        try {
          const models = await rpc.listModels();
          if (request === sessionModelRequest) sessionModels.value = models;
        } catch {
          // Missing models are surfaced in the UI.
        }
      };

      const triggerRefresh = () => {
        pendingRefresh = refreshModels();
      };
      watchReactivity(() => revision?.value, triggerRefresh);
      watch(() => selectedPreset.value?.id, triggerRefresh);
      triggerRefresh();

      return { rpc, refreshModels };
    });

    const preferredModelId = (): string | undefined => {
      const preset = selectedPreset.value;
      if (preset?.modelManaged) return this.prefs.presetModels?.[preset.id];
      return this.prefs.model;
    };

    const savePreferredModelId = (next: string): void => {
      const preset = selectedPreset.value;
      if (preset?.modelManaged) {
        this.prefs.presetModels = { ...(this.prefs.presetModels ?? {}), [preset.id]: next };
      } else {
        this.prefs.model = next;
      }
    };

    const selectedModel = computed(() => {
      const list = sessionModels.value;
      const preset = selectedPreset.value;
      const findModel = (id: string | undefined) =>
        id ? list.find((item) => item.id === id) : undefined;
      return (
        findModel(session()?.modelId) ??
        findModel(preferredModelId()) ??
        findModel(preset?.defaultModelId) ??
        list[0]
      );
    });

    const model = computed({
      get: () => selectedModel.value?.id ?? "",
      set: (next: string) => {
        savePreferredModelId(next);
        void rpc.configure({ modelId: next }).catch(() => undefined);
      },
    });

    const reasoning = computed({
      get: () => {
        const current = selectedModel.value;
        if (!current) return undefined;
        const saved = session()?.meta?.get(ChatReasoningField)?.[current.id];
        if (current.reasoning === true && typeof saved === "boolean") return saved;
        if (
          Array.isArray(current.reasoning) &&
          typeof saved === "string" &&
          current.reasoning.includes(saved)
        ) {
          return saved;
        }
        return current.defaultReasoning;
      },
      set: (value: ChatReasoning | undefined) => {
        const current = selectedModel.value;
        if (!current) return;
        model.value = current.id;
        const meta = session()?.meta;
        if (!meta) return;
        const choices = { ...meta.get(ChatReasoningField) };
        if (value === undefined) delete choices[current.id];
        else choices[current.id] = value;
        if (meta.get(ChatReasoningField) === choices) return;
        meta.set(ChatReasoningField, choices);
        this.sessions.commitMeta(sessionId);
      },
    });

    const models = computed(() => sessionModels.value);
    const selection: SessionModelSelection = {
      models,
      selectedModel,
      model,
      reasoning,
      refreshModels: () => {
        pendingRefresh = refreshModels();
        return pendingRefresh;
      },
      ensureModels: async () => {
        await pendingRefresh;
      },
    };
    this.sessionCache.set(sessionId, { scope, selection });
    return selection;
  }

  private disposeSession(sessionId: string): void {
    const entry = this.sessionCache.get(sessionId);
    if (!entry) return;
    entry.scope.dispose();
    this.sessionCache.delete(sessionId);
  }
}

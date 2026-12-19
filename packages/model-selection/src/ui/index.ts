import { UiAgentPresetService } from "@harness/agent-preset/ui";
import { brand } from "@harness/brand";
import { createDescriptor, CurrentScope, inject, optionalInject, type Scope } from "@harness/di";
import type { ModelId } from "@harness/model";
import { RpcClientService } from "@harness/rpc";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { StateSyncClientService } from "@harness/state-sync";
import { TransportClient } from "@harness/transport";
import { CrossTabSync, UiStorageService } from "@harness/ui-storage";
import { computed, onScopeDispose, watch, type ComputedRef, type WritableComputedRef } from "vue";
import { z } from "zod";
import { ModelSelectionRpcContract, ModelSelectionStateSyncContract } from "../contract.ts";
import {
  sessionModelIdField,
  SessionModelOptionsField,
  type ChatModel,
  type ModelOptionValue,
} from "../types.ts";

export { SessionModelOptionsField };

export interface SessionModelSelection {
  readonly models: ComputedRef<readonly ChatModel[]>;
  readonly selectedModel: ComputedRef<ChatModel | undefined>;
  readonly model: WritableComputedRef<ModelId | "">;
  readonly options: WritableComputedRef<Readonly<Record<string, ModelOptionValue>>>;
  ensureModels(): Promise<void>;
}

function waitForSynced(isSynced: () => boolean, scope?: Scope): Promise<void> {
  if (isSynced() || scope?.isDisposed) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      stop();
      resolve();
    };
    const stop = watch(
      isSynced,
      (synced) => {
        if (synced) done();
      },
      { immediate: true },
    );
    scope?.onDispose(done);
  });
}

export class UiModelSelectionService {
  readonly models: ComputedRef<readonly ChatModel[]>;
  readonly selectedModel: ComputedRef<ChatModel | undefined>;
  readonly model: WritableComputedRef<ModelId | "">;

  private readonly currentScope = inject(CurrentScope);
  private readonly agentPresets = optionalInject(UiAgentPresetService);
  private readonly sessions = inject(UiSessionManagerService);
  private readonly digests = inject(UiSessionDigestService);
  private readonly storage = inject(UiStorageService);
  private readonly transport = inject(TransportClient);
  private readonly stateSync = optionalInject(StateSyncClientService);
  private readonly modelsState = this.stateSync?.use(ModelSelectionStateSyncContract).models;
  private readonly sessionCache = new Map<
    SessionId,
    { readonly scope: Scope; readonly selection: SessionModelSelection }
  >();
  private readonly prefs = this.storage.use(
    "core:model-selection:prefs",
    {
      model: z.string().default(""),
    },
    new CrossTabSync(),
  );

  constructor() {
    this.models = computed(() => this.modelsState?.value ?? []);
    this.selectedModel = computed(() => {
      const list = this.models.value;
      return list.find((item) => item.id === this.prefs.model) ?? list[0];
    });
    this.model = computed({
      get: () => this.selectedModel.value?.id ?? "",
      set: (next: ModelId | "") => {
        this.prefs.model = next;
      },
    });

    this.sessions.hooks.remove.use((id, next) => {
      this.disposeSession(brand<SessionId>(id));
      next();
    });

    onScopeDispose(() => {
      for (const id of [...this.sessionCache.keys()]) {
        this.disposeSession(id);
      }
    });
  }

  async ensureModels(): Promise<void> {
    if (this.selectedModel.value !== undefined) return;
    await waitForSynced(() => this.modelsState?.synced ?? true);
  }

  forSession(sessionId: SessionId): SessionModelSelection {
    const cached = this.sessionCache.get(sessionId);
    if (cached) return cached.selection;

    const scope = this.currentScope.createChild({ id: `model-selection:${sessionId}` });
    scope.provide(TransportClient, this.transport.childScope(sessionId));
    scope.provide(RpcClientService, createDescriptor(RpcClientService));
    if (this.stateSync !== undefined) {
      scope.provide(StateSyncClientService, createDescriptor(StateSyncClientService));
    }

    const presetSelection = this.agentPresets?.forSession(sessionId);
    const selectedPreset = computed(() => presetSelection?.selectedPreset.value);
    const session = () => this.sessions.sessions.value.find((item) => item.id === sessionId);
    const sessionDigest = () => (session() ? this.digests.get(sessionId) : undefined);
    const sessionModelId = () => sessionDigest()?.get(sessionModelIdField);

    const { rpc, modelsState } = scope.run(() => ({
      rpc: scope.get(RpcClientService).use(ModelSelectionRpcContract),
      modelsState: optionalInject(StateSyncClientService)?.use(ModelSelectionStateSyncContract)
        .models,
    }));

    const models = computed(() => {
      if (modelsState?.synced) return modelsState.value ?? [];
      return selectedPreset.value?.modelManaged ? [] : this.models.value;
    });

    const selectedModel = computed(() => {
      const list = models.value;
      const preset = selectedPreset.value;
      const findModel = (id: string | undefined) =>
        id ? list.find((item) => item.id === id) : undefined;
      return (
        findModel(sessionModelId()) ??
        findModel(preset?.modelManaged ? undefined : this.prefs.model) ??
        findModel(preset?.defaultModelId) ??
        list[0]
      );
    });

    scope.run(() => {
      watch(
        () =>
          [
            session()?.draft,
            sessionModelId(),
            selectedPreset.value?.modelManaged,
            this.prefs.model,
            models.value,
          ] as const,
        ([draft, serverModelId, modelManaged, preferred, list]) => {
          if (
            draft === true &&
            !serverModelId &&
            !modelManaged &&
            preferred &&
            list.some((item) => item.id === preferred)
          ) {
            void rpc.configure({ modelId: brand<ModelId>(preferred) }).catch(() => undefined);
          }
        },
        { immediate: true },
      );
    });

    const model = computed({
      get: () => selectedModel.value?.id ?? "",
      set: (next: ModelId | "") => {
        if (!selectedPreset.value?.modelManaged) this.prefs.model = next;
        void rpc.configure({ modelId: next || null }).catch(() => undefined);
      },
    });

    const options = computed<Readonly<Record<string, ModelOptionValue>>>({
      get: () => {
        const current = selectedModel.value;
        if (!current || !current.options?.length) return {};
        const saved = sessionDigest()?.get(SessionModelOptionsField)?.[current.id];
        const resolved: Record<string, ModelOptionValue> = {};
        for (const opt of current.options) {
          const raw = saved?.[opt.key];
          const valid =
            opt.values === undefined
              ? typeof raw === "boolean"
              : typeof raw === "string" && opt.values.includes(raw);
          const value = valid ? raw : opt.default;
          if (value !== undefined) resolved[opt.key] = value;
        }
        return resolved;
      },
      set: (next: Readonly<Record<string, ModelOptionValue>>) => {
        const current = selectedModel.value;
        if (!current) return;
        const prev = sessionDigest()?.get(SessionModelOptionsField)?.[current.id] ?? {};
        const patch: Record<string, ModelOptionValue | null> = {};
        for (const key of Object.keys(prev)) {
          if (!(key in next)) patch[key] = null;
        }
        for (const [key, value] of Object.entries(next)) {
          patch[key] = value;
        }
        void rpc
          .configure({ modelId: current.id, options: patch })
          .catch(() => undefined);
      },
    });

    const ensureModels = async (): Promise<void> => {
      if (selectedModel.value !== undefined) return;
      await waitForSynced(
        () =>
          (modelsState?.synced ?? true) ||
          (!selectedPreset.value?.modelManaged && (this.modelsState?.synced ?? false)),
        scope,
      );
    };

    const selection: SessionModelSelection = {
      models,
      selectedModel,
      model,
      options,
      ensureModels,
    };
    this.sessionCache.set(sessionId, { scope, selection });
    return selection;
  }

  private disposeSession(sessionId: SessionId): void {
    const entry = this.sessionCache.get(sessionId);
    if (!entry) return;
    entry.scope.dispose();
    this.sessionCache.delete(sessionId);
  }
}

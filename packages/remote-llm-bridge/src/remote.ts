import { ProviderManagerService } from "@harness/provider-manager";
import {
  RemoteHostProvidersContract,
  RemoteHostProvidersStateSyncContract,
  type ConfiguredProviderInfo,
  type RemoteExecutionTarget,
  type RemoteHostProviderSummary,
} from "@harness/provider-manager/contract";
import { brand } from "@harness/brand";
import { createDescriptor, CurrentScope, inject, optionalInject, useServices, type Scope } from "@harness/di";
import {
  LlmError,
  StreamFinishChunk,
  StreamStartChunk,
  type LlmChunk,
  type LlmErrorRetryOptions,
  type LlmResponse,
  type LlmStream,
} from "@harness/llm";
import {
  LlmModelInfo,
  ModelIdField,
  ModelProviderField,
  ModelService,
  type ModelId,
  type ModelProviderId,
} from "@harness/model";
import {
  DelegatingModelService,
  ModelProvider,
  ModelProviderManager,
  type ModelRequest,
} from "@harness/model-provider";
import { RpcClientService, RpcServerService } from "@harness/rpc";
import {
  StateSyncClientService,
  StateSyncServerService,
  SyncedValueHost,
} from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { TransportClient, type TransportPayload } from "@harness/transport";
import { deserializeValue, serializeValue } from "@harness/variants";
import {
  computed,
  onScopeDispose,
  shallowRef,
  watch,
  type ComputedRef,
  type ShallowRef,
} from "reactivity";
import {
  HostLlmBridgeRpcContract,
  HostLlmBridgeStateSyncContract,
  HostLlmBridgeStreamContract,
  type HostProviderEntry,
} from "./contract.ts";

interface SerializedLlmError {
  readonly __llmError: true;
  readonly message: string;
  readonly retry?: LlmErrorRetryOptions;
}

function isSerializedLlmError(value: unknown): value is SerializedLlmError {
  return (
    typeof value === "object" && value !== null && (value as SerializedLlmError).__llmError === true
  );
}

function toRemoteModelInfo(
  model: LlmModelInfo,
  remoteId: ModelProviderId,
  hostProviderId: ModelProviderId,
): LlmModelInfo {
  const prefix = `${hostProviderId}/`;
  const shortId = model.id.startsWith(prefix) ? model.id.slice(prefix.length) : model.id;
  return new LlmModelInfo(model)
    .set(ModelIdField, brand<ModelId>(`${remoteId}/${shortId}`))
    .set(ModelProviderField, remoteId);
}

function toHostRequest(
  request: ModelRequest,
  remoteId: ModelProviderId,
  hostProviderId: ModelProviderId,
): Record<string, unknown> {
  const prefix = `${remoteId}/`;
  const shortModel = request.model.startsWith(prefix)
    ? request.model.slice(prefix.length)
    : request.model;
  const hostModel =
    hostProviderId.startsWith("local:") || request.model.startsWith(prefix)
      ? `${hostProviderId}/${shortModel}`
      : request.model;
  const { signal: _signal, ...rest } = request;
  return serializeValue({
    ...rest,
    provider: hostProviderId,
    model: hostModel,
  }) as Record<string, unknown>;
}

interface ProxyEntryState {
  readonly id: ModelProviderId;
  readonly hostProviderId: ModelProviderId;
  readonly models: readonly LlmModelInfo[];
}

import type { HostLlmStreamFrame } from "./contract.ts";

interface HostStreamClient {
  stream(input: Record<string, unknown>, signal?: AbortSignal): AsyncIterable<HostLlmStreamFrame>;
}

interface HostRpcClient {
  listProviders(): Promise<readonly HostProviderEntry[]>;
  setExecution(input: { hostProviderId: ModelProviderId; execution: RemoteExecutionTarget }): Promise<void>;
}

class ProxyLlmProvider extends ModelProvider {
  private readonly state: ShallowRef<ProxyEntryState>;
  private readonly streamClient: HostStreamClient;

  constructor(state: ShallowRef<ProxyEntryState>, streamClient: HostStreamClient) {
    super();
    this.state = state;
    this.streamClient = streamClient;
  }

  get models(): readonly LlmModelInfo[] {
    return this.state.value.models;
  }

  override setupModel(modelId: ModelId): void {
    useServices([
      [
        ModelService,
        createDescriptor(DelegatingModelService, modelId, {
          models: this.models,
          stream: (request) => this.streamRequest(request),
        }),
      ],
    ]);
  }

  private streamRequest(request: ModelRequest): LlmStream {
    const { id: remoteId, hostProviderId } = this.state.value;
    const wireRequest = toHostRequest(request, remoteId, hostProviderId);
    let resolveResult!: (response: LlmResponse) => void;
    let rejectResult!: (reason: unknown) => void;
    let settled = false;
    const resultPromise = new Promise<LlmResponse>((resolve, reject) => {
      resolveResult = (res) => {
        if (settled) return;
        settled = true;
        resolve(res);
      };
      rejectResult = (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      };
    });
    resultPromise.catch(() => {});

    const streamClient = this.streamClient;
    return {
      result: () => resultPromise,
      async *[Symbol.asyncIterator](): AsyncGenerator<LlmChunk> {
        try {
          yield StreamStartChunk.create();
          for await (const frame of streamClient.stream(wireRequest, request.signal)) {
            if (frame.type === "error") {
              const error = new LlmError(frame.message, { retry: frame.retry });
              rejectResult(error);
              throw error;
            }
            const rawChunk = deserializeValue(frame.chunk) as LlmChunk;
            if (rawChunk instanceof StreamStartChunk) continue;
            if (rawChunk instanceof StreamFinishChunk) {
              const rawErr = rawChunk.response.error as unknown;
              const chunk = isSerializedLlmError(rawErr)
                ? StreamFinishChunk.create({
                    response: {
                      ...rawChunk.response,
                      error: new LlmError(rawErr.message, { retry: rawErr.retry }).info,
                    },
                  })
                : rawChunk;
              resolveResult(chunk.response);
              yield chunk;
              return;
            }
            yield rawChunk;
          }
          const err = new LlmError("Host LLM stream ended without a finish frame", { retry: {} });
          rejectResult(err);
          throw err;
        } catch (error) {
          rejectResult(error);
          throw error;
        }
      },
    };
  }
}

interface MountedRemoteProvider {
  readonly kind: "configured" | "proxy";
  readonly scope: Scope;
  readonly configuredInfo?: ShallowRef<ConfiguredProviderInfo>;
  readonly proxyState?: ShallowRef<ProxyEntryState>;
}

class DelegatingTransport extends TransportClient {
  constructor(private readonly target: TransportClient) {
    super();
  }

  override call(path: string, body?: TransportPayload, signal?: AbortSignal) {
    return this.target.call(path, body, signal);
  }

  override stream(path: string, body?: TransportPayload, signal?: AbortSignal) {
    return this.target.stream(path, body, signal);
  }
}

export class RemoteHostLlmBridgeService {
  private readonly rootScope = inject(CurrentScope);
  private readonly manager = inject(ModelProviderManager);
  private readonly providerManager = optionalInject(ProviderManagerService);
  private readonly reverseScope: Scope;
  private readonly hostRpc: HostRpcClient;
  private readonly hostStream: HostStreamClient;
  private readonly hostRevision: ShallowRef<string> & { readonly synced: boolean };
  private readonly mounted = new Map<ModelProviderId, MountedRemoteProvider>();
  private readonly entries = shallowRef<readonly RemoteHostProviderSummary[]>([]);
  private readonly version = shallowRef(0);
  private refreshSeq = 0;

  readonly providers: ComputedRef<readonly RemoteHostProviderSummary[]> = computed(
    () => this.entries.value,
  );
  readonly revision: ComputedRef<string> = computed(
    () => `${this.version.value}:${this.hostRevision.value}`,
  );

  constructor(reverseTransport: TransportClient) {
    const reverseScope = this.rootScope.createChild({ id: "remote-host-llm-bridge" });
    this.reverseScope = reverseScope;
    reverseScope.provideAll([
      [TransportClient, createDescriptor(DelegatingTransport, reverseTransport)],
      RpcClientService,
      StreamClientService,
      StateSyncClientService,
    ]);

    this.hostRpc = reverseScope.get(RpcClientService).use(HostLlmBridgeRpcContract);
    this.hostStream = reverseScope.get(StreamClientService).use(HostLlmBridgeStreamContract);
    this.hostRevision = reverseScope
      .get(StateSyncClientService)
      .use(HostLlmBridgeStateSyncContract).revision;

    watch(
      () => [this.hostRevision.synced, this.hostRevision.value] as const,
      ([synced]) => {
        if (!synced) return;
        void this.refresh();
      },
      { immediate: true },
    );

    const rpcServer = optionalInject(RpcServerService);
    const stateSyncServer = optionalInject(StateSyncServerService);
    if (rpcServer && stateSyncServer) {
      const hostRevision = new SyncedValueHost(this.revision);
      stateSyncServer.useHandlers(RemoteHostProvidersStateSyncContract, {
        revision: () => hostRevision,
      });
      rpcServer.useHandlers(RemoteHostProvidersContract, {
        list: () => this.providers.value,
        setExecution: ({ id, execution }) => this.setExecution(brand<ModelProviderId>(id), execution),
      });
    }

    onScopeDispose(() => {
      for (const entry of this.mounted.values()) {
        entry.scope.dispose();
      }
      this.mounted.clear();
      void this.reverseScope.dispose();
    });
  }

  async refresh(): Promise<void> {
    const seq = ++this.refreshSeq;
    const hostEntries = await this.hostRpc.listProviders();
    if (seq !== this.refreshSeq) return;

    const nextIds = new Set(hostEntries.map((item) => item.id));
    for (const [id, existing] of this.mounted) {
      if (!nextIds.has(id)) {
        this.mounted.delete(id);
        existing.scope.dispose();
      }
    }

    const summaries: RemoteHostProviderSummary[] = [];
    for (const entry of hostEntries) {
      this.reconcileEntry(entry);
      summaries.push({
        id: entry.id,
        hostProviderId: entry.hostProviderId,
        name: entry.name,
        baseUrl: entry.kind === "configured" ? entry.summary.baseUrl : entry.baseUrl,
        modelCount: entry.models.length,
        execution: entry.execution,
        configurable: entry.configurable,
      });
    }
    this.entries.value = summaries;
    this.version.value++;
  }

  async setExecution(id: ModelProviderId, execution: RemoteExecutionTarget): Promise<void> {
    const target = this.entries.value.find((item) => item.id === id);
    if (!target) {
      throw new Error(`Unknown host provider '${id}'`);
    }
    await this.hostRpc.setExecution({ hostProviderId: target.hostProviderId, execution });
    await this.refresh();
  }

  private reconcileEntry(entry: HostProviderEntry): void {
    const existing = this.mounted.get(entry.id);
    if (existing && existing.kind !== entry.kind) {
      this.mounted.delete(entry.id);
      existing.scope.dispose();
    }

    if (entry.kind === "configured") {
      const current = this.mounted.get(entry.id);
      if (current?.configuredInfo) {
        current.configuredInfo.value = entry.info;
        return;
      }
      const state = shallowRef<ConfiguredProviderInfo>(entry.info);
      const scope = this.providerManager?.mountExternal(state);
      if (scope) {
        this.mounted.set(entry.id, { kind: "configured", scope, configuredInfo: state });
      }
      return;
    }

    const models = entry.models.map((raw) =>
      toRemoteModelInfo(deserializeValue(raw) as LlmModelInfo, entry.id, entry.hostProviderId),
    );
    const proxyStateValue: ProxyEntryState = {
      id: entry.id,
      hostProviderId: entry.hostProviderId,
      models,
    };
    const current = this.mounted.get(entry.id);
    if (current?.proxyState) {
      current.proxyState.value = proxyStateValue;
      return;
    }
    const proxyState = shallowRef<ProxyEntryState>(proxyStateValue);
    const scope = this.manager.createProviderScope(entry.id);
    scope.provide(ModelProvider, createDescriptor(ProxyLlmProvider, proxyState, this.hostStream));
    this.mounted.set(entry.id, { kind: "proxy", scope, proxyState });
  }
}

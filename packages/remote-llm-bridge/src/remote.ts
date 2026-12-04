import {
  RemoteHostProvidersContract,
  RemoteHostProvidersStateSyncContract,
  type RemoteExecutionTarget,
  type RemoteHostProviderSummary,
} from "@harness/configured-model-providers/contract";
import { ConfiguredLlmProvider, type RuntimeProvider } from "@harness/configured-model-providers/llm";
import { createDescriptor, CurrentScope, inject, optionalInject, type Scope } from "@harness/di";
import {
  LlmError,
  LlmProvider,
  type LlmChunk,
  type LlmModelInfo,
  type LlmRequest,
  type LlmResponse,
  type LlmStream,
} from "@harness/llm";
import { ModelProviderManager } from "@harness/model-provider";
import { RpcClientService, RpcServerService } from "@harness/rpc";
import { StateSyncClientService, StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { Transport, type TransportPayload } from "@harness/transport";
import { deserializeValue, serializeValue } from "@harness/variants";
import { computed, onScopeDispose, shallowRef, watch, type ComputedRef, type ShallowRef } from "reactivity";
import {
  HostLlmBridgeRpcContract,
  HostLlmBridgeStateSyncContract,
  HostLlmBridgeStreamContract,
  type HostProviderEntry,
} from "./contract.ts";

interface SerializedLlmError {
  readonly __llmError: true;
  readonly message: string;
  readonly retryable?: boolean;
}

function isSerializedLlmError(value: unknown): value is SerializedLlmError {
  return typeof value === "object" && value !== null && (value as SerializedLlmError).__llmError === true;
}

function toRemoteModelInfo(
  model: LlmModelInfo,
  remoteId: string,
  hostProviderId: string,
): LlmModelInfo {
  const prefix = `${hostProviderId}/`;
  const shortId = model.id.startsWith(prefix) ? model.id.slice(prefix.length) : model.id;
  return {
    ...model,
    id: `${remoteId}/${shortId}`,
    provider: remoteId,
  };
}

function toHostRequest(
  request: LlmRequest,
  remoteId: string,
  hostProviderId: string,
): Record<string, unknown> {
  const prefix = `${remoteId}/`;
  const shortModel = request.model.startsWith(prefix) ? request.model.slice(prefix.length) : request.model;
  const hostModel = hostProviderId.startsWith("local:") || request.model.startsWith(prefix)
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
  readonly id: string;
  readonly hostProviderId: string;
  readonly models: readonly LlmModelInfo[];
}

import type { HostLlmStreamFrame } from "./contract.ts";

interface HostStreamClient {
  stream(input: Record<string, unknown>, signal?: AbortSignal): AsyncIterable<HostLlmStreamFrame>;
}

interface HostRpcClient {
  listProviders(): Promise<readonly HostProviderEntry[]>;
  setExecution(input: { hostProviderId: string; execution: RemoteExecutionTarget }): Promise<void>;
}

class ProxyLlmProvider extends LlmProvider {
  private readonly state: ShallowRef<ProxyEntryState>;
  private readonly streamClient: HostStreamClient;

  constructor(
    state: ShallowRef<ProxyEntryState>,
    streamClient: HostStreamClient,
  ) {
    super();
    this.state = state;
    this.streamClient = streamClient;
  }

  get models(): readonly LlmModelInfo[] {
    return this.state.value.models;
  }

  stream(request: LlmRequest): LlmStream {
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
          for await (const frame of streamClient.stream(wireRequest, request.signal)) {
            if (frame.type === "error") {
              const error = new LlmError(frame.message, { retryable: frame.retryable });
              rejectResult(error);
              throw error;
            }
            const rawChunk = deserializeValue(frame.chunk) as LlmChunk;
            if (rawChunk.type === "finish") {
              const rawErr = rawChunk.response.error as unknown;
              const chunk: LlmChunk = isSerializedLlmError(rawErr)
                ? {
                    type: "finish",
                    response: {
                      ...rawChunk.response,
                      error: new LlmError(rawErr.message, { retryable: rawErr.retryable }),
                    },
                  }
                : rawChunk;
              resolveResult(chunk.response);
              yield chunk;
              return;
            }
            yield rawChunk;
          }
          const err = new LlmError("Host LLM stream ended without a finish frame", { retryable: true });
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
  readonly configuredState?: ShallowRef<RuntimeProvider | undefined>;
  readonly proxyState?: ShallowRef<ProxyEntryState>;
}

class DelegatingTransport extends Transport {
  constructor(private readonly target: Transport) {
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
  private readonly reverseScope: Scope;
  private readonly hostRpc: HostRpcClient;
  private readonly hostStream: HostStreamClient;
  private readonly hostRevision: ShallowRef<string> & { readonly synced: boolean };
  private readonly mounted = new Map<string, MountedRemoteProvider>();
  private readonly entries = shallowRef<readonly RemoteHostProviderSummary[]>([]);
  private readonly version = shallowRef(0);
  private refreshSeq = 0;

  readonly providers: ComputedRef<readonly RemoteHostProviderSummary[]> = computed(
    () => this.entries.value,
  );
  readonly revision: ComputedRef<string> = computed(
    () => `${this.version.value}:${this.hostRevision.value}`,
  );

  constructor(reverseTransport: Transport) {
    const reverseScope = this.rootScope.createChild({ id: "remote-host-llm-bridge" });
    this.reverseScope = reverseScope;
    reverseScope.provideAll([
      [Transport, createDescriptor(DelegatingTransport, reverseTransport)],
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
        setExecution: ({ id, execution }) => this.setExecution(id, execution),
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

  async setExecution(id: string, execution: RemoteExecutionTarget): Promise<void> {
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
      const runtime: RuntimeProvider = {
        summary: entry.summary,
        apiKey: entry.apiKey,
        catalog: entry.catalog,
      };
      const current = this.mounted.get(entry.id);
      if (current?.configuredState) {
        current.configuredState.value = runtime;
        return;
      }
      const state = shallowRef<RuntimeProvider | undefined>(runtime);
      const scope = this.manager.create({ id: entry.id });
      scope.provide(LlmProvider, createDescriptor(ConfiguredLlmProvider, state));
      this.mounted.set(entry.id, { kind: "configured", scope, configuredState: state });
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
    const scope = this.manager.create({ id: entry.id });
    scope.provide(LlmProvider, createDescriptor(ProxyLlmProvider, proxyState, this.hostStream));
    this.mounted.set(entry.id, { kind: "proxy", scope, proxyState });
  }
}

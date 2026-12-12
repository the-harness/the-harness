import { ProviderManagerService } from "@harness/provider-manager";
import type { RemoteExecutionTarget } from "@harness/provider-manager/contract";
import { brand } from "@harness/brand";
import { CurrentScope, inject } from "@harness/di";
import { LlmError, StreamFinishChunk, type LlmResponse } from "@harness/llm";
import { ModelService, type ModelId, type ModelProviderId } from "@harness/model";
import { ModelProviderManager } from "@harness/model-provider";
import { RpcServerService } from "@harness/rpc";
import { SqliteService } from "@harness/sqlite";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { StreamServerService } from "@harness/stream";
import { RootServerTransport, ServerTransport } from "@harness/transport";
import { deserializeValue, serializeValue } from "@harness/variants";
import { computed, ref } from "reactivity";
import {
  HostLlmBridgeRpcContract,
  HostLlmBridgeStateSyncContract,
  HostLlmBridgeStreamContract,
  type HostProviderEntry,
} from "./contract.ts";

interface ExecutionRow {
  readonly provider_id: string;
  readonly execution: string;
}

export function createHostLlmBridgeTransport(harnessId: string): RootServerTransport {
  const scope = inject(CurrentScope).createChild({ id: `host-llm-bridge:${harnessId}` });
  const sqlite = inject(SqliteService);
  const configured = inject(ProviderManagerService);
  const manager = inject(ModelProviderManager);
  const llm = inject(ModelProviderManager);
  const overrideVersion = ref(0);

  const overrides = new Map<ModelProviderId, RemoteExecutionTarget>();
  void (async () => {
    await sqlite.createTable(
      "remote_llm_execution",
      `
    harness_id TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    execution TEXT NOT NULL,
    PRIMARY KEY (harness_id, provider_id)
  `,
    );

    for (const row of await sqlite.read<ExecutionRow>(
      "SELECT provider_id, execution FROM remote_llm_execution WHERE harness_id = ?",
      harnessId,
    )) {
      if (row.execution === "remote" || row.execution === "host") {
        overrides.set(brand<ModelProviderId>(row.provider_id), row.execution);
      }
    }
  })();

  const getExecution = (hostProviderId: ModelProviderId): RemoteExecutionTarget =>
    overrides.get(hostProviderId) ?? "remote";

  const setExecution = (hostProviderId: ModelProviderId, execution: RemoteExecutionTarget): void => {
    overrides.set(hostProviderId, execution);
    sqlite.write(
      `INSERT INTO remote_llm_execution (harness_id, provider_id, execution) VALUES (?, ?, ?)
         ON CONFLICT (harness_id, provider_id) DO UPDATE SET execution = excluded.execution`,
      harnessId,
      hostProviderId,
      execution,
    );
  };

  scope.provideAll([
    [ServerTransport, RootServerTransport],
    RpcServerService,
    StreamServerService,
    StateSyncServerService,
  ]);

  const listProviders = (): readonly HostProviderEntry[] => {
    const entries: HostProviderEntry[] = [];
    const configuredIds = new Set<ModelProviderId>();

    for (const info of configured.providers.value) {
      const hostProviderId = brand<ModelProviderId>(info.id);
      configuredIds.add(hostProviderId);
      const id = brand<ModelProviderId>(`remote-host:${hostProviderId}`);
      const execution = getExecution(hostProviderId);
      const providerModels = manager.providers.get(hostProviderId)?.getOptional(ModelProvider)?.models ?? [];
      const serializedModels = providerModels.map((model) => serializeValue(model));
      if (execution === "remote") {
        entries.push({
          kind: "configured",
          id,
          hostProviderId,
          name: info.name,
          execution: "remote",
          configurable: true,
          info: { ...info, id },
          models: serializedModels,
        });
      } else {
        entries.push({
          kind: "proxy",
          id,
          hostProviderId,
          name: info.name,
          baseUrl: typeof info.config.baseUrl === "string" ? info.config.baseUrl : undefined,
          execution: "host",
          configurable: true,
          models: serializedModels,
        });
      }
    }

    for (const [hostProviderId, providerScope] of manager.providers) {
      if (configuredIds.has(hostProviderId) || hostProviderId.startsWith("remote-host:")) {
        continue;
      }
      const provider = providerScope.getOptional(ModelProvider);
      if (!provider || provider.models.length === 0) continue;
      entries.push({
        kind: "proxy",
        id: brand<ModelProviderId>(`remote-host:${hostProviderId}`),
        hostProviderId,
        name: hostProviderId === "deepseek" ? "DeepSeek" : hostProviderId,
        execution: "host",
        configurable: false,
        models: provider.models.map((model) => serializeValue(model)),
      });
    }

    return entries;
  };

  scope.run(() => {
    const revision = new SyncedValueHost(
      computed(() => {
        const providerRevs = configured.providers.value.map((p) => p.revision).join(",");
        const modelIds = llm.models.map((m) => `${m.provider}:${m.id}`).join(",");
        return `${overrideVersion.value}:${providerRevs}:${modelIds}`;
      }),
    );

    scope.get(StateSyncServerService).useHandlers(HostLlmBridgeStateSyncContract, {
      revision: () => revision,
    });

    scope.get(RpcServerService).useHandlers(HostLlmBridgeRpcContract, {
      listProviders,
      setExecution: async ({ hostProviderId, execution }) => {
        setExecution(hostProviderId, execution);
        overrideVersion.value++;
      },
    });

    scope.get(StreamServerService).useHandlers(HostLlmBridgeStreamContract, {
      async *stream(rawRequest, context) {
        const request = deserializeValue(rawRequest) as {
          readonly provider?: ModelProviderId;
          readonly model: ModelId;
        } & Record<string, unknown>;
        const modelScope = manager.getModelScope(request.model);
        if (modelScope === undefined) {
          yield { type: "error", message: `Unknown host provider '${request.provider}'` };
          return;
        }
        try {
          for await (const chunk of modelScope
            .get(ModelService)
            .stream({ ...request, signal: context.signal } as never)) {
            if (context.signal?.aborted) return;
            if (chunk instanceof StreamFinishChunk && chunk.response.error) {
              const err = chunk.response.error;
              yield {
                type: "chunk",
                chunk: serializeValue(
                  StreamFinishChunk.create({
                    response: {
                      ...chunk.response,
                      error: {
                        __llmError: true,
                        message: err.message,
                        retry: err instanceof LlmError ? err.info.retry : undefined,
                      },
                    } as LlmResponse,
                  }),
                ),
              };
            } else {
              yield { type: "chunk", chunk: serializeValue(chunk) };
            }
          }
        } catch (error) {
          if (context.signal?.aborted) return;
          const message = error instanceof Error ? error.message : String(error);
          const retry = error instanceof LlmError ? error.info.retry : undefined;
          yield { type: "error", message, retry };
        }
      },
    });
  });

  return scope.get(ServerTransport) as RootServerTransport;
}

import { ConfiguredModelProviders } from "@harness/configured-model-providers";
import type { RemoteExecutionTarget } from "@harness/configured-model-providers/contract";
import { CurrentScope, inject } from "@harness/di";
import { LlmError, LlmProvider, LlmService } from "@harness/llm";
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
  const configured = inject(ConfiguredModelProviders);
  const manager = inject(ModelProviderManager);
  const llm = inject(LlmService);
  const overrideVersion = ref(0);

  sqlite.createTable(
    "remote_llm_execution",
    `
    harness_id TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    execution TEXT NOT NULL,
    PRIMARY KEY (harness_id, provider_id)
  `,
  );

  const overrides = new Map<string, RemoteExecutionTarget>();
  for (const row of sqlite.read<ExecutionRow>(
    "SELECT provider_id, execution FROM remote_llm_execution WHERE harness_id = ?",
    harnessId,
  )) {
    if (row.execution === "remote" || row.execution === "host") {
      overrides.set(row.provider_id, row.execution);
    }
  }

  const getExecution = (hostProviderId: string): RemoteExecutionTarget =>
    overrides.get(hostProviderId) ?? "remote";

  const setExecution = (hostProviderId: string, execution: RemoteExecutionTarget): void => {
    overrides.set(hostProviderId, execution);
    sqlite.write(() => [
      [
        `INSERT INTO remote_llm_execution (harness_id, provider_id, execution) VALUES (?, ?, ?)
         ON CONFLICT (harness_id, provider_id) DO UPDATE SET execution = excluded.execution`,
        harnessId,
        hostProviderId,
        execution,
      ],
    ]);
  };

  scope.provideAll([
    [ServerTransport, RootServerTransport],
    RpcServerService,
    StreamServerService,
    StateSyncServerService,
  ]);

  const listProviders = (): readonly HostProviderEntry[] => {
    const entries: HostProviderEntry[] = [];
    const configuredIds = new Set<string>();

    for (const stored of configured.exportStoredProviders()) {
      const hostProviderId = stored.summary.id;
      configuredIds.add(hostProviderId);
      const id = `remote-host:${hostProviderId}`;
      const execution = getExecution(hostProviderId);
      const serializedModels = stored.models.map((model) => serializeValue(model));
      if (execution === "remote") {
        entries.push({
          kind: "configured",
          id,
          hostProviderId,
          name: stored.summary.name,
          execution: "remote",
          configurable: true,
          summary: { ...stored.summary, id },
          apiKey: stored.apiKey,
          catalog: stored.catalog ? [...stored.catalog] : undefined,
          models: serializedModels,
        });
      } else {
        entries.push({
          kind: "proxy",
          id,
          hostProviderId,
          name: stored.summary.name,
          baseUrl: stored.summary.baseUrl,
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
      const provider = providerScope.getOptional(LlmProvider);
      if (!provider || provider.models.length === 0) continue;
      entries.push({
        kind: "proxy",
        id: `remote-host:${hostProviderId}`,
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
        const request = deserializeValue(rawRequest) as Parameters<LlmProvider["stream"]>[0];
        const providerScope = manager.providers.get(request.provider);
        const provider = providerScope && !providerScope.isDisposed
          ? providerScope.getOptional(LlmProvider)
          : undefined;
        if (!provider) {
          yield { type: "error", message: `Unknown host provider '${request.provider}'`, retryable: false };
          return;
        }
        try {
          for await (const chunk of provider.stream({ ...request, signal: context.signal })) {
            if (context.signal?.aborted) return;
            if (chunk.type === "finish" && chunk.response.error) {
              const err = chunk.response.error;
              yield {
                type: "chunk",
                chunk: serializeValue({
                  ...chunk,
                  response: {
                    ...chunk.response,
                    error: {
                      __llmError: true,
                      message: err.message,
                      retryable: err instanceof LlmError ? err.retryable : undefined,
                    },
                  },
                }),
              };
            } else {
              yield { type: "chunk", chunk: serializeValue(chunk) };
            }
          }
        } catch (error) {
          if (context.signal?.aborted) return;
          const message = error instanceof Error ? error.message : String(error);
          const retryable = error instanceof LlmError ? error.retryable : undefined;
          yield { type: "error", message, retryable };
        }
      },
    });
  });

  return scope.get(ServerTransport) as RootServerTransport;
}

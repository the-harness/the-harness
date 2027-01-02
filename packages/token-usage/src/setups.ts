import { AllAccessCapabilities, useAccessGuard, useRequestAccess } from "@harness/access";
import { brand } from "@harness/brand";
import {
  createDescriptor,
  defineSetup,
  inject,
  optionalInject,
  useServices,
  useSetup,
} from "@harness/di";
import {
  CacheReadTokensField,
  CacheWriteTokensField,
  InputTokensField,
  OutputTokensField,
  ReasoningTokensField,
  type LlmUsage,
} from "@harness/llm";
import { ModelUsageSource, type ModelProviderId } from "@harness/model";
import { ModelProviderManager } from "@harness/model-provider";
import { RpcServerService } from "@harness/rpc";
import { SessionDigestStore } from "@harness/session-digest";
import type { SessionId } from "@harness/session-manager/types";
import { SessionRuntimeManager } from "@harness/session-runtime";
import {
  SessionAccessResource,
  SessionReadCapability,
} from "@harness/session-manager/access";
import { sessionTitleField } from "@harness/session-title/types";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { computed, onScopeDispose, shallowRef, watch } from "reactivity";
import { summarizeSessionRecords } from "./aggregation.ts";
import {
  SessionTokenUsageStateSyncContract,
  TokenUsageAmbientStateSyncContract,
  TokenUsageRpcContract,
  type SessionTokenUsageSummaryDto,
  type TokenUsageAggregationDto,
  type TokenUsageBucketsDto,
  type TokenUsageRecordDto,
  type TokenUsageSliceDto,
} from "./contract.ts";
import { TokenUsageModelService } from "./modelService.ts";
import { SessionTokenUsageService } from "./session.ts";
import { TokenUsageStore } from "./store.ts";
import type {
  SessionTokenUsageSummary,
  TokenUsageAggregation,
  TokenUsageGroupQuery,
  TokenUsageRecord,
  TokenUsageSlice,
  TokenUsageTotals,
} from "./types.ts";

function resolveSourceLabel(sourceType: string): string {
  try {
    const instance = ModelUsageSource.deserialize({
      $variants: ["core:model:usage-source", sourceType],
    });
    const label = instance.label;
    if (typeof label === "string" && label.trim().length > 0) {
      return label;
    }
  } catch {
    // Fall back to raw sourceType when variant is unregistered or abstract.
  }
  return sourceType;
}

function resolveSessionTitle(
  digests: SessionDigestStore | undefined,
  sessionId?: SessionId,
): string | undefined {
  return sessionId !== undefined
    ? digests?.digests.get(sessionId)?.get(sessionTitleField)
    : undefined;
}

function toTokenUsageBucketsDto(usage: LlmUsage): TokenUsageBucketsDto {
  const outputTokens = usage.get(OutputTokensField);
  const cacheReadTokens = usage.get(CacheReadTokensField);
  const cacheWriteTokens = usage.get(CacheWriteTokensField);
  const reasoningTokens = usage.get(ReasoningTokensField);
  return {
    inputTokens: usage.get(InputTokensField) ?? 0,
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
  };
}

function toTokenUsageRecordDto(
  record: TokenUsageRecord,
  digests?: SessionDigestStore,
): TokenUsageRecordDto {
  const sessionTitle = resolveSessionTitle(digests, record.sessionId);
  return {
    id: record.id,
    ...(record.sessionId !== undefined ? { sessionId: record.sessionId } : {}),
    ...(record.parentSessionId !== undefined ? { parentSessionId: record.parentSessionId } : {}),
    ...(record.rootSessionId !== undefined ? { rootSessionId: record.rootSessionId } : {}),
    ...(record.workspaceId !== undefined ? { workspaceId: record.workspaceId } : {}),
    ...(record.messageId !== undefined ? { messageId: record.messageId } : {}),
    sourceType: record.sourceType,
    sourcePath: record.sourcePath,
    sourceLabel: record.source.label,
    ...(sessionTitle !== undefined ? { sessionTitle } : {}),
    providerId: record.providerId,
    modelId: record.modelId,
    ...(record.servedModelId !== undefined ? { servedModelId: record.servedModelId } : {}),
    status: record.status,
    usage: toTokenUsageBucketsDto(record.usage),
    ...(record.cost !== undefined ? { cost: record.cost } : {}),
    createdAt: record.createdAt,
  };
}

function toSessionTokenUsageSummaryDto(
  summary: SessionTokenUsageSummary,
  digests?: SessionDigestStore,
): SessionTokenUsageSummaryDto {
  return {
    sessionId: summary.sessionId,
    totals: summary.totals,
    byModel: summary.byModel,
    bySource: summary.bySource.map((group) => ({
      ...group,
      label: resolveSourceLabel(group.key),
    })),
    ...(summary.lastRecord !== undefined
      ? { lastRecord: toTokenUsageRecordDto(summary.lastRecord, digests) }
      : {}),
  };
}

function toTokenUsageAggregationDto(
  aggregation: TokenUsageAggregation,
  digests?: SessionDigestStore,
): TokenUsageAggregationDto {
  return {
    ...aggregation,
    bySource: aggregation.bySource.map((group) => ({
      ...group,
      label: resolveSourceLabel(group.key),
    })),
    bySession: aggregation.bySession.map((group) => {
      const title = resolveSessionTitle(digests, group.key);
      return title !== undefined ? { ...group, title } : group;
    }),
  };
}

async function toTokenUsageSliceDtos(
  slices: readonly TokenUsageSlice[],
  filter: TokenUsageGroupQuery,
  store: TokenUsageStore,
  digests?: SessionDigestStore,
  providers?: ModelProviderManager,
): Promise<readonly TokenUsageSliceDto[]> {
  const modelProviderMap = new Map<string, ModelProviderId>();
  const needsModelProviderLookup =
    filter.groupBy.includes("model") &&
    !filter.groupBy.includes("provider") &&
    filter.providerId === undefined;

  if (needsModelProviderLookup) {
    if (providers) {
      for (const model of providers.models) {
        if (!modelProviderMap.has(model.id)) {
          modelProviderMap.set(model.id, model.provider);
        }
      }
    }
    const hasUnresolvedModel = slices.some(
      (slice) => typeof slice.key.model === "string" && !modelProviderMap.has(slice.key.model),
    );
    if (hasUnresolvedModel) {
      const modelProviderSlices = await store.queryGroups({
        ...filter,
        groupBy: ["model", "provider"],
      });
      for (const pair of modelProviderSlices) {
        if (
          typeof pair.key.model === "string" &&
          typeof pair.key.provider === "string" &&
          !modelProviderMap.has(pair.key.model)
        ) {
          modelProviderMap.set(pair.key.model, brand<ModelProviderId>(pair.key.provider));
        }
      }
    }
  }

  return slices.map((slice) => {
    let label: string | undefined;
    if (typeof slice.key.source === "string") {
      label = resolveSourceLabel(slice.key.source);
    } else if (typeof slice.key.session === "string") {
      label = resolveSessionTitle(digests, brand<SessionId>(slice.key.session));
    } else if (typeof slice.key.rootSession === "string") {
      label = resolveSessionTitle(digests, brand<SessionId>(slice.key.rootSession));
    }

    let providerId: ModelProviderId | undefined;
    if (typeof slice.key.provider === "string") {
      providerId = brand<ModelProviderId>(slice.key.provider);
    } else if (typeof slice.key.model === "string") {
      providerId = filter.providerId ?? modelProviderMap.get(slice.key.model);
    }

    return {
      key: slice.key,
      totals: slice.totals,
      ...(label !== undefined ? { label } : {}),
      ...(providerId !== undefined ? { providerId } : {}),
    };
  });
}

function startOfTodayMs(now = new Date()): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}

export const useTokenUsage = defineSetup(() => {
  const store = inject(TokenUsageStore);
  const providers = optionalInject(ModelProviderManager);
  providers?.hooks.wrapModelService.use((context, next) => {
    const wrapped = next();
    return new TokenUsageModelService(wrapped, store, {
      providerId: context.providerId,
      modelId: context.modelId,
    });
  });
});

export const useSessionTokenUsageSetupHook = defineSetup(() => {
  optionalInject(SessionRuntimeManager)?.hooks.setup.use(({ id }, next) => {
    useServices([createDescriptor(SessionTokenUsageService, { id })]);
    next();
  });
});

export const useTokenUsageRootHandlers = defineSetup(() => {
  const store = inject(TokenUsageStore);
  const digests = optionalInject(SessionDigestStore);
  const providers = optionalInject(ModelProviderManager);

  useAccessGuard(
    [
      TokenUsageRpcContract.endpoints.query.route,
      TokenUsageRpcContract.endpoints.queryGroups.route,
      TokenUsageRpcContract.endpoints.queryRecordsPage.route,
    ],
    (a) => a.can(SessionReadCapability.create()),
  );
  inject(RpcServerService).useHandlers(TokenUsageRpcContract, {
    query: async (input) => toTokenUsageAggregationDto(await store.query(input), digests),
    queryGroups: async (input) => {
      const slices = await store.queryGroups(input);
      return toTokenUsageSliceDtos(slices, input, store, digests, providers);
    },
    queryRecordsPage: async (input) => {
      const page = await store.queryRecordsPage(input);
      return {
        records: page.records.map((record) => toTokenUsageRecordDto(record, digests)),
        ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
        hasMore: page.hasMore,
      };
    },
    reprice: (input) => store.reprice(input),
  });

  const today = shallowRef<TokenUsageTotals | undefined>(undefined);
  let disposed = false;
  let refreshSeq = 0;
  let lastDayStart = -1;

  const refreshToday = () => {
    if (disposed || store.revision === 0) return;
    const seq = ++refreshSeq;
    const from = startOfTodayMs();
    lastDayStart = from;
    void store
      .query({ timeRange: { from } })
      .then((aggregation) => {
        if (disposed || seq !== refreshSeq) return;
        today.value = aggregation.totals;
      })
      .catch(() => {
        // Ignore errors if the store was disposed mid-query.
      });
  };

  watch(
    () => store.revision,
    (rev) => {
      if (rev > 0) refreshToday();
    },
    { immediate: true },
  );

  onScopeDispose(() => {
    disposed = true;
  });

  const requestAccess = useRequestAccess();
  const todayHost = new SyncedValueHost(today);
  useAccessGuard(TokenUsageAmbientStateSyncContract.endpoints.today.readRoute, () => true);
  inject(StateSyncServerService).useHandlers(TokenUsageAmbientStateSyncContract, {
    today: ({ meta }) => {
      if (!requestAccess(meta).can(SessionReadCapability.create())) {
        return undefined;
      }
      if (store.revision > 0 && startOfTodayMs() !== lastDayStart) {
        refreshToday();
      }
      return todayHost;
    },
  });
});

export const useTokenUsageSessionHandlers = defineSetup(() => {
  const digests = optionalInject(SessionDigestStore);
  optionalInject(SessionRuntimeManager)?.hooks.setup.use((_, next) => {
    next();
    useSetup(() => {
      const sessionUsage = optionalInject(SessionTokenUsageService);
      const stateSync = optionalInject(StateSyncServerService);
      if (!sessionUsage || !stateSync) return;

      const requestAccess = useRequestAccess();
      const ownHost = new SyncedValueHost(
        computed(() => toSessionTokenUsageSummaryDto(sessionUsage.own.value, digests)),
      );
      const familyHost = new SyncedValueHost(
        computed(() => toSessionTokenUsageSummaryDto(sessionUsage.family.value, digests)),
      );
      const cacheBustsHost = new SyncedValueHost(sessionUsage.cacheBusts);

      useAccessGuard(
        [
          SessionTokenUsageStateSyncContract.endpoints.own.readRoute,
          SessionTokenUsageStateSyncContract.endpoints.family.readRoute,
          SessionTokenUsageStateSyncContract.endpoints.cacheBusts.readRoute,
        ],
        (a) => a.can(SessionReadCapability.create()),
      );
      stateSync.useHandlers(SessionTokenUsageStateSyncContract, {
        own: () => ownHost,
        family: ({ meta }) => {
          const access = requestAccess(meta);
          if (access.can(AllAccessCapabilities.create())) return familyHost;
          const filteredRecords = sessionUsage.subtreeRecords.value.filter(
            (record) =>
              record.sessionId !== undefined &&
              access.can(
                SessionReadCapability.create(),
                SessionAccessResource.create({ sessionId: record.sessionId }),
              ),
          );
          return toSessionTokenUsageSummaryDto(
            summarizeSessionRecords(sessionUsage.id, filteredRecords),
            digests,
          );
        },
        cacheBusts: () => cacheBustsHost,
      });
    });
  });
});

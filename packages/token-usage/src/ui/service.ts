import { brand } from "@harness/brand";
import {
  createDescriptor,
  CurrentScope,
  inject,
  onServiceInit,
  optionalInject,
  type Scope,
} from "@harness/di";
import type { ModelId, ModelProviderId } from "@harness/model";
import { RpcClientService } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { StateSyncClientService } from "@harness/state-sync";
import { TransportClient } from "@harness/transport";
import { computed, onScopeDispose, ref, shallowRef, type ComputedRef, type Ref } from "vue";
import {
  SessionTokenUsageStateSyncContract,
  TokenUsageAmbientStateSyncContract,
  TokenUsageRpcContract,
  type SessionTokenUsageSummaryDto,
  type TokenUsageAggregationDto,
  type TokenUsageRecordsPageDto,
  type TokenUsageSliceDto,
} from "../contract.ts";
import type {
  CacheBustEvent,
  TokenUsageGroupQuery,
  TokenUsageQuery,
  TokenUsageRecordFilter,
  TokenUsageRepriceFilter,
  TokenUsageRepriceResult,
  TokenUsageTotals,
} from "../types.ts";

export type TokenUsageAnalyticsSection =
  | "overview"
  | "models"
  | "providers"
  | "sources"
  | "sessions"
  | "requests";

export interface AnalyticsFocusRequest {
  readonly section?: TokenUsageAnalyticsSection;
  readonly sessionId?: SessionId;
  readonly sessionTitle?: string;
  readonly providerId?: ModelProviderId;
  readonly modelId?: ModelId;
  readonly sourceType?: string;
  readonly sourceLabel?: string;
  readonly day?: string;
}

export interface SessionTokenUsageView {
  readonly own: ComputedRef<SessionTokenUsageSummaryDto | undefined>;
  readonly family: ComputedRef<SessionTokenUsageSummaryDto | undefined>;
  readonly cacheBusts: ComputedRef<readonly CacheBustEvent[]>;
}

interface CachedSessionEntry {
  readonly scope?: Scope;
  readonly view: SessionTokenUsageView;
}

type TokenUsageRpcClient = ReturnType<RpcClientService["use"]> extends infer _
  ? {
      query(filter?: TokenUsageQuery): Promise<TokenUsageAggregationDto>;
      queryGroups(filter: TokenUsageGroupQuery): Promise<readonly TokenUsageSliceDto[]>;
      queryRecordsPage(filter?: TokenUsageRecordFilter): Promise<TokenUsageRecordsPageDto>;
      reprice(filter?: TokenUsageRepriceFilter): Promise<TokenUsageRepriceResult>;
    }
  : never;

export class UiTokenUsageService {
  readonly today: ComputedRef<TokenUsageTotals | undefined>;
  readonly isOpen: Ref<boolean> = ref(false);
  readonly pendingFocus: Ref<AnalyticsFocusRequest | null> = ref(null);

  private readonly currentScope = inject(CurrentScope);
  private readonly rpc = optionalInject(RpcClientService);
  private readonly stateSync = optionalInject(StateSyncClientService);
  private readonly transport = optionalInject(TransportClient);
  private readonly sessions = optionalInject(UiSessionManagerService);

  private readonly ambientTodayState = shallowRef<
    { readonly value: TokenUsageTotals | undefined } | undefined
  >(undefined);
  private rpcClient: TokenUsageRpcClient | undefined;
  private readonly sessionCache = new Map<SessionId, CachedSessionEntry>();

  constructor() {
    this.today = computed(() => this.ambientTodayState.value?.value);

    onServiceInit(() => {
      if (this.stateSync) {
        this.ambientTodayState.value = this.stateSync.use(
          TokenUsageAmbientStateSyncContract,
        ).today;
      }
      if (this.rpc) {
        this.rpcClient = this.rpc.use(TokenUsageRpcContract) as unknown as TokenUsageRpcClient;
      }
      this.sessions?.hooks.remove.use((id, next) => {
        this.disposeSession(brand<SessionId>(id));
        next();
      });
    });

    onScopeDispose(() => {
      for (const entry of this.sessionCache.values()) {
        entry.scope?.dispose();
      }
      this.sessionCache.clear();
    });
  }

  openAnalytics(focus?: AnalyticsFocusRequest): void {
    if (focus) {
      this.pendingFocus.value = focus;
    }
    this.isOpen.value = true;
  }

  closeAnalytics(): void {
    this.isOpen.value = false;
  }

  focusAnalytics(request: AnalyticsFocusRequest): void {
    this.pendingFocus.value = request;
  }

  consumePendingFocus(): AnalyticsFocusRequest | null {
    const current = this.pendingFocus.value;
    this.pendingFocus.value = null;
    return current;
  }

  forSession(sessionId: SessionId): SessionTokenUsageView {
    const cached = this.sessionCache.get(sessionId);
    if (cached) return cached.view;

    if (!this.transport || !this.stateSync) {
      const emptyView: SessionTokenUsageView = {
        own: computed(() => undefined),
        family: computed(() => undefined),
        cacheBusts: computed(() => []),
      };
      this.sessionCache.set(sessionId, { view: emptyView });
      return emptyView;
    }

    const scope = this.currentScope.createChild({ id: `token-usage:${sessionId}` });
    scope.provide(TransportClient, this.transport.childScope(sessionId));
    scope.provide(StateSyncClientService, createDescriptor(StateSyncClientService));

    const synced = scope.run(() =>
      scope.get(StateSyncClientService).use(SessionTokenUsageStateSyncContract),
    );

    const view: SessionTokenUsageView = {
      own: computed(() => synced.own.value),
      family: computed(() => synced.family.value),
      cacheBusts: computed(() => synced.cacheBusts.value ?? []),
    };

    this.sessionCache.set(sessionId, { scope, view });
    return view;
  }

  async query(filter?: TokenUsageQuery): Promise<TokenUsageAggregationDto> {
    return await this.getRpcClient().query(filter);
  }

  async queryGroups(filter: TokenUsageGroupQuery): Promise<readonly TokenUsageSliceDto[]> {
    return await this.getRpcClient().queryGroups(filter);
  }

  async queryRecordsPage(filter?: TokenUsageRecordFilter): Promise<TokenUsageRecordsPageDto> {
    return await this.getRpcClient().queryRecordsPage(filter);
  }

  async reprice(filter?: TokenUsageRepriceFilter): Promise<TokenUsageRepriceResult> {
    return await this.getRpcClient().reprice(filter);
  }

  private getRpcClient(): TokenUsageRpcClient {
    if (!this.rpcClient) {
      if (!this.rpc) {
        throw new Error("RpcClientService is not available in UiTokenUsageService scope");
      }
      this.rpcClient = this.rpc.use(TokenUsageRpcContract) as unknown as TokenUsageRpcClient;
    }
    return this.rpcClient;
  }

  private disposeSession(sessionId: SessionId): void {
    const entry = this.sessionCache.get(sessionId);
    if (!entry) return;
    entry.scope?.dispose();
    this.sessionCache.delete(sessionId);
  }
}

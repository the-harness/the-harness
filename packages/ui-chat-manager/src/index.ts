import { StateSyncClientService } from "@harness/state-sync";
import { createDescriptor, CurrentScope, inject, type Scope } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { SessionRuntimeRpcContract } from "@harness/session-runtime/contract";
import { optionalInject } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StreamClientService } from "@harness/stream";
import {
  TransportClient,
  type TransportCallOptions,
  type TransportPayload,
  type TransportResource,
} from "@harness/transport";
import { onScopeDispose, shallowReactive, watch } from "vue";

// Extensible setup hooks for each chat's UI scope.
export interface UiChatManagerHooks {
  readonly setupChat: HookSlot<{ readonly sessionId: SessionId }>;
}

export interface UiChatManagerOptions {
  readonly warmHighWater?: number;
  readonly warmLowWater?: number;
  readonly idleTtlMs?: number;
  readonly sweepIntervalMs?: number;
}

const DEFAULT_WARM_HIGH_WATER = 12;
const DEFAULT_WARM_LOW_WATER = 8;
const DEFAULT_IDLE_TTL_MS = 10 * 60_000;
const DEFAULT_SWEEP_INTERVAL_MS = 60_000;

class ActivatingTransportClient extends TransportClient {
  constructor(
    private readonly inner: TransportClient,
    private readonly ensureReady: () => Promise<void>,
  ) {
    super();
  }

  override async call(
    route: string,
    options?: TransportCallOptions,
  ): Promise<TransportPayload | void> {
    await this.ensureReady();
    return this.inner.call(route, options);
  }

  override async *stream(
    route: string,
    options?: TransportCallOptions,
  ): AsyncIterable<string | Uint8Array> {
    await this.ensureReady();
    yield* this.inner.stream(route, options);
  }

  override async resource(
    route: string,
    options?: Pick<TransportCallOptions, "scope" | "input" | "signal" | "meta">,
  ): Promise<TransportResource | undefined> {
    await this.ensureReady();
    return this.inner.resource(route, options);
  }

  override resourceUrl(
    route: string,
    options?: Pick<TransportCallOptions, "scope" | "input">,
  ): string | undefined {
    return this.inner.resourceUrl(route, options);
  }
}

export class UiChatManagerService {
  readonly hooks: UiChatManagerHooks = { setupChat: new HookSlot() };

  private readonly warmHighWater: number;
  private readonly warmLowWater: number;
  private readonly idleTtlMs: number;
  private readonly sweepIntervalMs: number;
  private readonly currentScope = inject(CurrentScope);
  private readonly sessions = inject(UiSessionManagerService);
  private readonly transport = inject(TransportClient);
  private readonly runtimeRpc = optionalInject(RpcClientService)?.use(SessionRuntimeRpcContract);
  private readonly agents = shallowReactive(new Map<SessionId, Scope>());
  private readonly holders = new Map<SessionId, number>();
  private readonly activating = new Map<SessionId, Promise<void>>();
  private readonly lastAccessedAt = new Map<SessionId, number>();
  private readonly eligibleSinceAt = new Map<SessionId, number>();
  private evictionScheduled = false;

  constructor(options: UiChatManagerOptions = {}) {
    this.warmHighWater = options.warmHighWater ?? DEFAULT_WARM_HIGH_WATER;
    this.warmLowWater = options.warmLowWater ?? DEFAULT_WARM_LOW_WATER;
    this.idleTtlMs = options.idleTtlMs ?? DEFAULT_IDLE_TTL_MS;
    this.sweepIntervalMs = options.sweepIntervalMs ?? DEFAULT_SWEEP_INTERVAL_MS;

    this.sessions.hooks.remove.use((id, next) => {
      this.dispose(id);
      next();
    });

    watch(this.sessions.activeId, (activeId, previousId) => {
      const now = Date.now();
      if (previousId) {
        this.lastAccessedAt.set(previousId, now);
        this.scheduleEviction();
      }
      if (activeId) {
        this.lastAccessedAt.set(activeId, now);
        this.eligibleSinceAt.delete(activeId);
      }
    });

    const sweepTimer = setInterval(() => this.evict(), this.sweepIntervalMs);

    onScopeDispose(() => {
      clearInterval(sweepTimer);
      for (const id of [...this.agents.keys()]) {
        this.dispose(id);
      }
    });
  }

  scope(sessionId: SessionId): Scope {
    return this.agentScope(sessionId);
  }

  retain(sessionId: SessionId): () => void {
    this.holders.set(sessionId, (this.holders.get(sessionId) ?? 0) + 1);
    this.lastAccessedAt.set(sessionId, Date.now());
    this.eligibleSinceAt.delete(sessionId);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = (this.holders.get(sessionId) ?? 1) - 1;
      if (next <= 0) {
        this.holders.delete(sessionId);
        if (this.agents.has(sessionId)) {
          this.lastAccessedAt.set(sessionId, Date.now());
          this.scheduleEviction();
        }
      } else {
        this.holders.set(sessionId, next);
      }
    };
  }

  evict(): void {
    const now = Date.now();
    const toEvict: SessionId[] = [];
    const warm: Array<{ readonly id: SessionId; readonly lastAccessed: number }> = [];

    for (const id of this.agents.keys()) {
      if (this.isProtected(id)) {
        this.eligibleSinceAt.delete(id);
        continue;
      }
      let eligibleSince = this.eligibleSinceAt.get(id);
      if (eligibleSince === undefined) {
        eligibleSince = now;
        this.eligibleSinceAt.set(id, eligibleSince);
      }
      if (now - eligibleSince >= this.idleTtlMs) {
        toEvict.push(id);
      } else {
        warm.push({ id, lastAccessed: this.lastAccessedAt.get(id) ?? eligibleSince });
      }
    }

    if (warm.length > this.warmHighWater) {
      warm.sort((a, b) => a.lastAccessed - b.lastAccessed);
      const excess = warm.length - this.warmLowWater;
      for (let i = 0; i < excess; i++) {
        toEvict.push(warm[i]!.id);
      }
    }

    for (const id of toEvict) {
      if (this.agents.has(id) && !this.isProtected(id)) {
        this.dispose(id);
      }
    }
  }

  dispose(sessionId: SessionId): void {
    const scope = this.agents.get(sessionId);
    this.agents.delete(sessionId);
    if (scope !== undefined) {
      scope.dispose();
    }
    this.lastAccessedAt.delete(sessionId);
    this.eligibleSinceAt.delete(sessionId);
  }

  private isProtected(sessionId: SessionId): boolean {
    return (this.holders.get(sessionId) ?? 0) > 0 || this.sessions.activeId.value === sessionId;
  }

  private scheduleEviction(): void {
    if (this.evictionScheduled) return;
    this.evictionScheduled = true;
    queueMicrotask(() => {
      this.evictionScheduled = false;
      this.evict();
    });
  }

  private agentScope(sessionId: SessionId): Scope {
    const existing = this.agents.get(sessionId);
    if (existing !== undefined) {
      this.lastAccessedAt.set(sessionId, Date.now());
      return existing;
    }

    const scope = this.currentScope.createChild({ id: `chat:${sessionId}` });
    const ensureActivated = () => {
      const existingActivation = this.activating.get(sessionId);
      if (existingActivation) return existingActivation;
      const task = (async () => {
        await this.sessions.waitCreated(sessionId);
        await this.runtimeRpc?.activate({ id: sessionId });
      })().finally(() => {
        this.activating.delete(sessionId);
      });
      this.activating.set(sessionId, task);
      return task;
    };
    void ensureActivated().catch(() => {});
    const scoped = this.transport.childScope(sessionId);
    scope.provide(
      TransportClient,
      createDescriptor(
        ActivatingTransportClient,
        new scoped.ctor(...scoped.staticArguments),
        ensureActivated,
      ),
    );
    scope.provide(RpcClientService, createDescriptor(RpcClientService));
    scope.provide(StreamClientService, createDescriptor(StreamClientService));
    scope.provide(StateSyncClientService, createDescriptor(StateSyncClientService));
    this.agents.set(sessionId, scope);
    this.lastAccessedAt.set(sessionId, Date.now());
    scope.setup(() => {
      this.hooks.setupChat.run({ sessionId });
    });
    this.scheduleEviction();
    return scope;
  }
}

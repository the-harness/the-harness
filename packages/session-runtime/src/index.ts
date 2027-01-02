import { createDescriptor, CurrentScope, inject, optionalInject, type Scope } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import { SessionDraftService } from "@harness/session-draft";
import { SessionManager, type SessionId } from "@harness/session-manager";
import {
  computed,
  onScopeDispose,
  ref,
  shallowReactive,
  toValue,
  watch,
  type MaybeRefOrGetter,
} from "reactivity";

const DEFAULT_WARM_HIGH_WATER = 12;
const DEFAULT_WARM_LOW_WATER = 8;
const DEFAULT_IDLE_TTL_MS = 10 * 60_000;

export interface SessionRuntimeManagerOptions {
  readonly warmHighWater?: number;
  readonly warmLowWater?: number;
  readonly idleTtlMs?: number;
}

export interface SessionSetupInput {
  readonly id: SessionId;
  readonly scope: Scope;
}

export interface SessionRuntimeHooks {
  readonly setup: HookSlot<SessionSetupInput>;
}

export interface SessionLease extends Disposable {
  readonly scope: Scope;
}

export class SessionRuntime {
  readyPromise: Promise<void> = Promise.resolve();
  lastAccessedAt = Date.now();

  private readonly drafts = optionalInject(SessionDraftService);
  private readonly leases = ref(0);
  private readonly sources = shallowReactive(new Set<MaybeRefOrGetter<boolean>>());

  readonly isProtected = computed(() => {
    if (this.leases.value > 0 || this.drafts?.isDraft(this.id) === true) {
      return true;
    }
    for (const source of this.sources) {
      if (toValue(source)) return true;
    }
    return false;
  });

  constructor(
    readonly id: SessionId,
    readonly scope: Scope,
  ) {}

  lease(): Disposable {
    this.leases.value++;
    this.lastAccessedAt = Date.now();
    let released = false;
    return {
      [Symbol.dispose]: () => {
        if (released) return;
        released = true;
        this.leases.value--;
        this.lastAccessedAt = Date.now();
      },
    };
  }

  useKeepAlive(source: MaybeRefOrGetter<boolean>): void {
    this.sources.add(source);
    onScopeDispose(() => this.sources.delete(source));
  }
}

export class SessionRuntimeManager {
  readonly hooks: SessionRuntimeHooks = {
    setup: new HookSlot(),
  };

  private readonly sessions = inject(SessionManager);
  private readonly currentScope = inject(CurrentScope);
  private readonly runtimes = shallowReactive(new Map<SessionId, SessionRuntime>());
  private readonly warmHighWater: number;
  private readonly warmLowWater: number;
  private readonly idleTtlMs: number;

  constructor(options: SessionRuntimeManagerOptions = {}) {
    this.warmHighWater = options.warmHighWater ?? DEFAULT_WARM_HIGH_WATER;
    this.warmLowWater = options.warmLowWater ?? DEFAULT_WARM_LOW_WATER;
    this.idleTtlMs = options.idleTtlMs ?? DEFAULT_IDLE_TTL_MS;

    watch(
      () => [...this.runtimes.values()].filter((rt) => !rt.isProtected.value),
      (warm) => {
        if (warm.length <= this.warmHighWater) return;
        warm.sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);
        for (let i = 0; i < warm.length - this.warmLowWater; i++) {
          this.dispose(warm[i]!.id);
        }
      },
    );

    onScopeDispose(() => {
      for (const rt of this.runtimes.values()) rt.scope.dispose();
      this.runtimes.clear();
    });
  }

  scopeOf(id: SessionId): Scope | undefined {
    const rt = this.runtimes.get(id);
    if (rt) rt.lastAccessedAt = Date.now();
    return rt?.scope;
  }

  async activate(id: SessionId): Promise<Scope> {
    using lease = await this.acquire(id);
    return lease.scope;
  }

  async acquire(id: SessionId): Promise<SessionLease> {
    if (!(await this.sessions.exists(id))) throw new Error(`Session '${id}' does not exist`);
    const rt = this.runtimes.get(id) ?? this.mountSession(id);
    const lease = rt.lease();
    try {
      await rt.readyPromise;
      return { scope: rt.scope, [Symbol.dispose]: lease[Symbol.dispose] };
    } catch (error) {
      lease[Symbol.dispose]();
      throw error;
    }
  }

  private mountSession(id: SessionId): SessionRuntime {
    const scope = this.currentScope.createChild({ id: `session:${id}` });
    scope.provide(SessionRuntime, createDescriptor(SessionRuntime, id, scope));
    const rt = scope.get(SessionRuntime);
    this.runtimes.set(id, rt);
    try {
      scope.setup(() => this.hooks.setup.run({ id, scope }));
      rt.readyPromise = scope.ready().catch((error: unknown) => {
        if (!scope.isDisposed) throw error;
      });
      scope.run(() => {
        watch(
          rt.isProtected,
          (protectedNow, _prev, onCleanup) => {
            if (protectedNow) return;
            const timer = setTimeout(() => {
              if (!rt.isProtected.value) this.dispose(id);
            }, this.idleTtlMs);
            timer.unref?.();
            onCleanup(() => clearTimeout(timer));
          },
          { immediate: true, flush: "sync" },
        );
      });
      return rt;
    } catch (error) {
      this.runtimes.delete(id);
      scope.dispose();
      throw error;
    }
  }

  dispose(id: SessionId): void {
    const rt = this.runtimes.get(id);
    if (!rt) return;
    this.runtimes.delete(id);
    rt.scope.dispose();
  }
}

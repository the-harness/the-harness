import { AllAccessCapabilities } from "@harness/access";
import { UiAccessService } from "@harness/access/ui";
import { defineSetup, inject, optionalInject, type Scope } from "@harness/di";
import { UiGatewayService } from "@harness/gateway/ui";
import type { HarnessId } from "@harness/harness-identity/types";
import { RpcClientService, type RpcClient } from "@harness/rpc";
import { StreamClientService, type StreamClient } from "@harness/stream";
import { ExtensibleVariants } from "@harness/variants";
import { effectScope, onScopeDispose, watch, type EffectScope } from "reactivity";
import { FsRpcContract, FsStreamContract } from "../contract.ts";
import {
  decodeFsStreamError,
  FsCrossTargetError,
  FsError,
  FsInvalidPathError,
  FsOfflineError,
  FsPermissionError,
  FsUnsupportedError,
  unwrapFsRpcOutcome,
} from "../errors.ts";
import {
  compileExcludeRules,
  excludeCacheKey,
  isRelativePathExcluded,
  type CompiledExcludeRule,
} from "../exclude.ts";
import { FsPath, OsFsPath } from "../path.ts";
import { FsService, type FsProvider } from "../service.ts";
import type {
  FsCapabilities,
  FsReadDirOptions,
  FsReadDirResult,
  FsReadOptions,
  FsReadResult,
  FsStat,
  FsWatchEvent,
  FsWatchTarget,
  FsWriteOptions,
  FsWriteResult,
} from "../types.ts";

export interface HarnessFsProviderOptions {
  readonly resubscribeDebounceMs?: number;
  readonly reconnectInitialDelayMs?: number;
  readonly reconnectMaxDelayMs?: number;
}

const DEFAULT_RESUBSCRIBE_DEBOUNCE_MS = 50;
const DEFAULT_RECONNECT_INITIAL_DELAY_MS = 250;
const DEFAULT_RECONNECT_MAX_DELAY_MS = 5_000;

interface HarnessClientEntry {
  readonly scope: Scope;
  readonly effect: EffectScope;
  readonly rpc: RpcClient<typeof FsRpcContract>;
  readonly stream: StreamClient<typeof FsStreamContract>;
  readonly access: UiAccessService | undefined;
  readonly capabilitiesCache: Map<string, FsCapabilities>;
  readonly inFlightCapabilities: Map<string, Promise<FsCapabilities>>;
  capabilitiesGeneration: number;
}

interface CompiledWatchTarget {
  readonly target: FsWatchTarget;
  readonly excludeRules: readonly CompiledExcludeRule[];
}

interface MuxSubscriber {
  readonly targets: readonly CompiledWatchTarget[];
  readonly push: (event: FsWatchEvent) => void;
  readonly fail: (error: unknown) => void;
}

function canCacheExecutorCapabilities(access: UiAccessService | undefined): boolean {
  return access === undefined || access.can(AllAccessCapabilities.create());
}

function osFsPathCapabilitiesCacheKey(path: FsPath): string | undefined {
  if (!(path instanceof OsFsPath)) return undefined;
  if (path.constructor !== OsFsPath || ExtensibleVariants.isFallback(path)) return undefined;
  const platform = path.path.startsWith("/") ? "posix" : "win32";
  return `${path.executorId ?? ""}\0${platform}`;
}

function hasAnyCapability(caps: FsCapabilities): boolean {
  return caps.read || caps.write || caps.watch || caps.listDir;
}

function awaitWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function isNonRetryableWatchError(error: FsError): boolean {
  const { reason } = error;
  return (
    reason instanceof FsUnsupportedError ||
    reason instanceof FsInvalidPathError ||
    reason instanceof FsPermissionError ||
    (reason instanceof FsOfflineError && reason.notFound === true)
  );
}

function toClassifiedFsError(error: unknown, path: FsPath): FsError {
  if (error instanceof FsError) return error;
  const decoded = decodeFsStreamError(error);
  if (decoded) return decoded;
  const message = error instanceof Error ? error.message : String(error);
  if (message.startsWith("Forbidden:")) {
    return new FsError(FsPermissionError.create({ path, readonly: true }), message, {
      cause: error,
    });
  }
  if (message.startsWith("Unknown harnessId:") || message === "No harness registered") {
    return new FsError(FsOfflineError.create({ path, notFound: true }), message, { cause: error });
  }
  return new FsError(FsOfflineError.create({ path }), message, { cause: error });
}

function classifyTransportError(error: unknown, path: FsPath, signal?: AbortSignal): never {
  if (signal?.aborted) throw error;
  throw toClassifiedFsError(error, path);
}

function targetIdentityKey(target: FsWatchTarget): string {
  return `${target.path.key}\0${target.recursive ? "1" : "0"}\0${excludeCacheKey(target.exclude)}`;
}

function subscriberMatchesEvent(sub: MuxSubscriber, event: FsWatchEvent): boolean {
  for (const { target, excludeRules } of sub.targets) {
    if (event.path.equals(target.path)) {
      return true;
    }
    if (event.type === "reset" || event.type === "overflow") {
      if (target.recursive && event.path.isWithin(target.path)) return true;
      if (!target.recursive && target.path.isWithin(event.path)) return true;
      continue;
    }
    if (target.recursive) {
      const rel = event.path.relativeTo(target.path);
      if (rel === undefined) continue;
      const isDir = event.type === "addDir" || event.type === "unlinkDir";
      if (!isRelativePathExcluded(rel, isDir, excludeRules)) {
        return true;
      }
    }
  }
  return false;
}

class HarnessWatchMux {
  private readonly harnessId: HarnessId;
  private readonly getClient: () => HarnessClientEntry;
  private readonly isGatewayOnline: () => boolean;
  private readonly gateway: UiGatewayService;
  private readonly resubscribeDebounceMs: number;
  private readonly reconnectInitialDelayMs: number;
  private readonly reconnectMaxDelayMs: number;
  private readonly onEmpty: () => void;

  private readonly subscribers = new Set<MuxSubscriber>();
  private readonly stopWatchers: Array<() => void> = [];
  private activeSignature = "";
  private activeController: AbortController | undefined;
  private controlledAbortControllers = new WeakSet<AbortController>();
  private lastStreamStartAt = 0;
  private debounceTimer: ReturnType<typeof setTimeout> | undefined;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private reconnectAttempt = 0;
  private needsResetOnReconnect = false;
  private disposed = false;

  constructor(options: {
    readonly harnessId: HarnessId;
    readonly getClient: () => HarnessClientEntry;
    readonly isGatewayOnline: () => boolean;
    readonly gateway: UiGatewayService;
    readonly resubscribeDebounceMs: number;
    readonly reconnectInitialDelayMs: number;
    readonly reconnectMaxDelayMs: number;
    readonly onEmpty: () => void;
  }) {
    this.harnessId = options.harnessId;
    this.getClient = options.getClient;
    this.isGatewayOnline = options.isGatewayOnline;
    this.gateway = options.gateway;
    this.resubscribeDebounceMs = options.resubscribeDebounceMs;
    this.reconnectInitialDelayMs = options.reconnectInitialDelayMs;
    this.reconnectMaxDelayMs = options.reconnectMaxDelayMs;
    this.onEmpty = options.onEmpty;

    const scope = effectScope(true);
    scope.run(() => {
      watch(
        () => this.gateway.connected?.value ?? true,
        (connected) => {
          if (
            connected &&
            this.needsResetOnReconnect &&
            this.activeController === undefined &&
            !this.isRemoteHarnessDisconnected()
          ) {
            this.triggerImmediateReconnect();
          }
        },
      );
      watch(
        () => this.gateway.catalog.value,
        (catalog) => {
          if (this.disposed || catalog === undefined) return;
          const meta = catalog.items.find((h) => h.harnessId === this.harnessId);
          if (!meta) {
            this.failAll(
              new FsError(
                FsOfflineError.create({ notFound: true }),
                `Unknown harness: ${this.harnessId}`,
              ),
            );
            return;
          }
          if (
            meta.status === "connected" &&
            this.needsResetOnReconnect &&
            this.activeController === undefined
          ) {
            this.triggerImmediateReconnect();
          }
        },
      );
    });
    this.stopWatchers.push(() => scope.stop());
  }

  private getHarnessMeta() {
    return this.gateway.catalog.value?.items.find((h) => h.harnessId === this.harnessId);
  }

  private isRemoteHarnessDisconnected(): boolean {
    const meta = this.getHarnessMeta();
    return meta !== undefined && meta.kind !== "local" && meta.status !== "connected";
  }

  private failAll(error: FsError): void {
    this.clearTimers();
    this.abortActiveStream(true);
    for (const sub of Array.from(this.subscribers)) {
      sub.fail(error);
    }
  }

  addSubscriber(sub: MuxSubscriber): () => void {
    if (this.disposed) {
      throw new FsError(FsOfflineError.create(), "HarnessFsProvider has been disposed");
    }
    this.subscribers.add(sub);
    this.scheduleReconcile();
    return () => {
      if (!this.subscribers.delete(sub)) return;
      if (this.subscribers.size === 0) {
        this.dispose();
        this.onEmpty();
      } else {
        this.scheduleReconcile();
      }
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearTimers();
    this.abortActiveStream(true);
    for (const stop of this.stopWatchers) stop();
    this.stopWatchers.length = 0;
    this.subscribers.clear();
  }

  private clearTimers(): void {
    if (this.debounceTimer !== undefined) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = undefined;
    }
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
  }

  private computeUnionTargets(): { readonly targets: FsWatchTarget[]; readonly signature: string } {
    const deduped = new Map<string, FsWatchTarget>();
    for (const sub of this.subscribers) {
      for (const { target } of sub.targets) {
        const key = targetIdentityKey(target);
        if (!deduped.has(key)) {
          deduped.set(key, target);
        }
      }
    }
    const keys = [...deduped.keys()].sort();
    const targets = keys.map((key) => deduped.get(key)!);
    return { targets, signature: keys.join("\n") };
  }

  private scheduleReconcile(): void {
    if (this.disposed) return;
    const { signature } = this.computeUnionTargets();
    // If target set hasn't changed and a stream, reconnect timer, or parked reconnect covers it, do nothing.
    if (
      signature === this.activeSignature &&
      (this.activeController !== undefined ||
        this.reconnectTimer !== undefined ||
        this.needsResetOnReconnect)
    ) {
      if (this.debounceTimer !== undefined) {
        clearTimeout(this.debounceTimer);
        this.debounceTimer = undefined;
      }
      return;
    }
    // Never trigger an implicit connect when a remote (e.g. SSH) harness is disconnected.
    if (this.isRemoteHarnessDisconnected()) {
      this.needsResetOnReconnect = true;
      return;
    }
    if (this.debounceTimer !== undefined) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = undefined;
    }
    // Controlled target change: reconcile immediately on the leading edge when idle or past the
    // debounce window so new watches open before subsequent reads, while coalescing rapid follow-up
    // bursts into a single trailing resubscribe without emitting spurious reset.
    const elapsed = Date.now() - this.lastStreamStartAt;
    if (
      !this.needsResetOnReconnect &&
      this.reconnectTimer === undefined &&
      (this.activeController === undefined || elapsed >= this.resubscribeDebounceMs)
    ) {
      this.startStream(false);
      return;
    }
    const delay =
      !this.needsResetOnReconnect && this.reconnectTimer === undefined
        ? Math.max(1, this.resubscribeDebounceMs - elapsed)
        : this.resubscribeDebounceMs;
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = undefined;
      if (this.disposed || this.subscribers.size === 0) return;
      if (this.needsResetOnReconnect && this.isRemoteHarnessDisconnected()) return;
      this.startStream(false);
    }, delay);
  }

  private abortActiveStream(controlled: boolean): void {
    const controller = this.activeController;
    this.activeController = undefined;
    if (!controller) return;
    if (controlled) {
      this.controlledAbortControllers.add(controller);
    }
    controller.abort();
  }

  private triggerImmediateReconnect(): void {
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    if (this.disposed || this.subscribers.size === 0) return;
    this.startStream(true);
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.subscribers.size === 0 || this.reconnectTimer !== undefined) return;
    const catalog = this.gateway.catalog.value;
    if (catalog !== undefined) {
      const meta = catalog.items.find((h) => h.harnessId === this.harnessId);
      if (!meta) {
        this.failAll(
          new FsError(
            FsOfflineError.create({ notFound: true }),
            `Unknown harness: ${this.harnessId}`,
          ),
        );
        return;
      }
      // Park without timer for non-local harnesses while disconnected to avoid implicit SSH spawns.
      if (meta.kind !== "local" && meta.status !== "connected") {
        return;
      }
    }
    const delay = Math.min(
      this.reconnectInitialDelayMs * Math.pow(2, this.reconnectAttempt),
      this.reconnectMaxDelayMs,
    );
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (this.disposed || this.subscribers.size === 0) return;
      this.startStream(true);
    }, delay);
  }

  private emitResetAll(reason: string): void {
    for (const sub of Array.from(this.subscribers)) {
      for (const { target } of sub.targets) {
        sub.push({ type: "reset", path: target.path, reason });
      }
    }
  }

  private startStream(isReconnectAttempt: boolean): void {
    this.clearTimers();
    if (this.disposed || this.subscribers.size === 0) return;
    const { targets, signature } = this.computeUnionTargets();
    if (targets.length === 0) return;

    this.activeSignature = signature;
    this.lastStreamStartAt = Date.now();
    this.abortActiveStream(true);

    const controller = new AbortController();
    this.activeController = controller;
    void this.runStreamLoop(controller, targets, isReconnectAttempt);
  }

  private async runStreamLoop(
    controller: AbortController,
    targets: readonly FsWatchTarget[],
    isReconnectAttempt: boolean,
  ): Promise<void> {
    try {
      const client = this.getClient();
      if (isReconnectAttempt || this.needsResetOnReconnect) {
        if (this.isRemoteHarnessDisconnected()) {
          if (this.activeController === controller) {
            this.activeController = undefined;
          }
          this.needsResetOnReconnect = true;
          return;
        }
        if (!this.isGatewayOnline()) {
          throw new FsError(
            FsOfflineError.create({ path: targets[0]?.path }),
            `Harness '${this.harnessId}' is offline`,
          );
        }
        // Probe reachability before declaring reconnect healthy; a structured FsRpcOutcome
        // (even ok:false like FsNotFoundError) proves the remote harness is reachable again.
        await client.rpc.capabilities({ path: targets[0]!.path }, controller.signal);
        if (controller.signal.aborted || this.disposed) return;
      }

      const iterable = client.stream.watch({ targets }, controller.signal);
      const iterator = iterable[Symbol.asyncIterator]();

      if (isReconnectAttempt || this.needsResetOnReconnect) {
        this.needsResetOnReconnect = false;
        this.reconnectAttempt = 0;
        // Start pulling on the new stream before signalling reset so callers reloading
        // documents/trees cannot miss writes occurring during the reload.
        const firstNext = iterator.next();
        this.emitResetAll("reconnected");
        let step = await firstNext;
        while (!step.done) {
          if (controller.signal.aborted || this.disposed) return;
          this.dispatchEvent(step.value);
          step = await iterator.next();
        }
      } else {
        this.reconnectAttempt = 0;
        while (true) {
          const step = await iterator.next();
          if (step.done) break;
          if (controller.signal.aborted || this.disposed) return;
          this.dispatchEvent(step.value);
        }
      }

      if (this.controlledAbortControllers.has(controller) || this.disposed) {
        return;
      }
      if (this.activeController === controller) {
        this.activeController = undefined;
      }
      this.needsResetOnReconnect = true;
      this.scheduleReconnect();
    } catch (error) {
      if (
        this.controlledAbortControllers.has(controller) ||
        controller.signal.aborted ||
        this.disposed
      ) {
        return;
      }
      if (this.activeController === controller) {
        this.activeController = undefined;
      }
      const classified = toClassifiedFsError(error, targets[0]!.path);
      if (isNonRetryableWatchError(classified)) {
        this.failAll(classified);
        return;
      }
      this.needsResetOnReconnect = true;
      this.scheduleReconnect();
    }
  }

  private dispatchEvent(event: FsWatchEvent): void {
    for (const sub of Array.from(this.subscribers)) {
      if (subscriberMatchesEvent(sub, event)) {
        sub.push(event);
      }
    }
  }
}

export class HarnessFsProvider implements FsProvider<FsPath> {
  readonly type = FsPath;
  private readonly resubscribeDebounceMs: number;
  private readonly reconnectInitialDelayMs: number;
  private readonly reconnectMaxDelayMs: number;
  private readonly clients = new Map<HarnessId, HarnessClientEntry>();
  private readonly watchMuxes = new Map<HarnessId, HarnessWatchMux>();
  private disposed = false;

  constructor(private readonly gateway: UiGatewayService, options: HarnessFsProviderOptions = {}) {
    this.resubscribeDebounceMs = options.resubscribeDebounceMs ?? DEFAULT_RESUBSCRIBE_DEBOUNCE_MS;
    this.reconnectInitialDelayMs =
      options.reconnectInitialDelayMs ?? DEFAULT_RECONNECT_INITIAL_DELAY_MS;
    this.reconnectMaxDelayMs = options.reconnectMaxDelayMs ?? DEFAULT_RECONNECT_MAX_DELAY_MS;
  }

  match(path: FsPath): boolean {
    return typeof path.harnessId === "string" && path.harnessId.length > 0;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const mux of this.watchMuxes.values()) {
      mux.dispose();
    }
    this.watchMuxes.clear();
    for (const entry of this.clients.values()) {
      entry.effect.stop();
    }
    this.clients.clear();
  }

  private requireHarnessId(path: FsPath): HarnessId {
    const harnessId = path.harnessId;
    if (typeof harnessId !== "string" || harnessId.length === 0) {
      throw new FsError(
        FsUnsupportedError.create({ path }),
        `Path does not belong to any harness: ${path.display ?? path.key}`,
      );
    }
    return harnessId;
  }

  private assertKnownHarnessIfCatalogSynced(harnessId: HarnessId, path: FsPath): void {
    const catalog = this.gateway.catalog.value;
    if (catalog === undefined) return;
    const found = catalog.items.some((item) => item.harnessId === harnessId);
    if (!found) {
      throw new FsError(
        FsOfflineError.create({ path, notFound: true }),
        `Unknown harness: ${harnessId}`,
      );
    }
  }

  private isHarnessReadyForCapabilities(harnessId: HarnessId): "ready" | "offline" | "not-found" {
    if (this.gateway.connected && !this.gateway.connected.value) {
      return "offline";
    }
    const catalog = this.gateway.catalog.value;
    if (catalog === undefined) {
      return "offline";
    }
    const meta = catalog.items.find((item) => item.harnessId === harnessId);
    if (!meta) {
      return "not-found";
    }
    return meta.status === "connected" ? "ready" : "offline";
  }

  private getClient(harnessId: HarnessId): HarnessClientEntry {
    const existing = this.clients.get(harnessId);
    if (existing && !existing.scope.isDisposed) {
      return existing;
    }
    if (existing) {
      existing.effect.stop();
      this.clients.delete(harnessId);
    }
    const harnessScope = this.gateway.scope(harnessId);
    const created: HarnessClientEntry = harnessScope.run(() => {
      const effect = effectScope();
      const entry: HarnessClientEntry = effect.run(() => ({
        scope: harnessScope,
        effect,
        rpc: inject(RpcClientService).use(FsRpcContract),
        stream: inject(StreamClientService).use(FsStreamContract),
        access: optionalInject(UiAccessService),
        capabilitiesCache: new Map(),
        inFlightCapabilities: new Map(),
        capabilitiesGeneration: 0,
      }))!;
      const invalidateCapabilities = () => {
        entry.capabilitiesGeneration += 1;
        entry.capabilitiesCache.clear();
        entry.inFlightCapabilities.clear();
      };
      effect.run(() => {
        if (entry.access) {
          watch(
            () => entry.access!.authority.value,
            () => invalidateCapabilities(),
            { flush: "sync" },
          );
        }
        watch(
          () => {
            const readiness = this.isHarnessReadyForCapabilities(harnessId);
            const harnessMeta = this.gateway.harnesses?.value.find(
              (item) => item.harnessId === harnessId,
            );
            return (
              readiness === "ready" &&
              (harnessMeta === undefined || harnessMeta.status === "connected")
            );
          },
          (ready) => {
            if (!ready) {
              invalidateCapabilities();
            }
          },
          { flush: "sync" },
        );
        onScopeDispose(invalidateCapabilities);
      });
      return entry;
    });
    harnessScope.onDispose(() => {
      if (this.clients.get(harnessId) === created) {
        this.clients.delete(harnessId);
        created.effect.stop();
      }
    });
    this.clients.set(harnessId, created);
    return created;
  }

  async capabilities(path: FsPath, signal?: AbortSignal): Promise<FsCapabilities> {
    const harnessId = this.requireHarnessId(path);
    const readiness = this.isHarnessReadyForCapabilities(harnessId);
    if (readiness === "not-found") {
      throw new FsError(
        FsOfflineError.create({ path, notFound: true }),
        `Unknown harness: ${harnessId}`,
      );
    }
    // Never trigger an implicit WebSocket or SSH connection inside capabilities().
    if (readiness === "offline") {
      return { read: false, write: false, watch: false, listDir: false };
    }
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException("Aborted", "AbortError");
    }

    const entry = this.getClient(harnessId);
    const cacheKey = canCacheExecutorCapabilities(entry.access)
      ? osFsPathCapabilitiesCacheKey(path)
      : undefined;
    if (cacheKey !== undefined) {
      const cached = entry.capabilitiesCache.get(cacheKey);
      if (cached) {
        return { ...cached };
      }
      let pending = entry.inFlightCapabilities.get(cacheKey);
      if (!pending) {
        const generation = entry.capabilitiesGeneration;
        pending = (async () => {
          const outcome = await entry.rpc.capabilities({ path });
          const remoteCaps = unwrapFsRpcOutcome(outcome);
          if (
            !this.disposed &&
            !entry.scope.isDisposed &&
            entry.capabilitiesGeneration === generation &&
            canCacheExecutorCapabilities(entry.access) &&
            this.isHarnessReadyForCapabilities(harnessId) === "ready" &&
            hasAnyCapability(remoteCaps)
          ) {
            entry.capabilitiesCache.set(cacheKey, { ...remoteCaps });
          }
          return remoteCaps;
        })();
        entry.inFlightCapabilities.set(cacheKey, pending);
        void pending
          .finally(() => {
            if (entry.inFlightCapabilities.get(cacheKey) === pending) {
              entry.inFlightCapabilities.delete(cacheKey);
            }
          })
          .catch(() => {});
      }
      try {
        const remoteCaps = await awaitWithAbort(pending, signal);
        return { ...remoteCaps };
      } catch (error) {
        classifyTransportError(error, path, signal);
      }
    }

    try {
      const outcome = await entry.rpc.capabilities({ path }, signal);
      return { ...unwrapFsRpcOutcome(outcome) };
    } catch (error) {
      classifyTransportError(error, path, signal);
    }
  }

  async stat(path: FsPath, signal?: AbortSignal): Promise<FsStat> {
    const harnessId = this.requireHarnessId(path);
    this.assertKnownHarnessIfCatalogSynced(harnessId, path);
    try {
      const outcome = await this.getClient(harnessId).rpc.stat({ path }, signal);
      return unwrapFsRpcOutcome(outcome);
    } catch (error) {
      classifyTransportError(error, path, signal);
    }
  }

  async read(path: FsPath, options?: FsReadOptions, signal?: AbortSignal): Promise<FsReadResult> {
    const harnessId = this.requireHarnessId(path);
    this.assertKnownHarnessIfCatalogSynced(harnessId, path);
    try {
      const outcome = await this.getClient(harnessId).rpc.read(
        { path, ...(options?.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}) },
        signal,
      );
      return unwrapFsRpcOutcome(outcome);
    } catch (error) {
      classifyTransportError(error, path, signal);
    }
  }

  async write(
    path: FsPath,
    bytes: Uint8Array,
    options?: FsWriteOptions,
    signal?: AbortSignal,
  ): Promise<FsWriteResult> {
    const harnessId = this.requireHarnessId(path);
    this.assertKnownHarnessIfCatalogSynced(harnessId, path);
    try {
      const outcome = await this.getClient(harnessId).rpc.write(
        {
          path,
          bytes,
          ...(options?.expectedVersion !== undefined
            ? { expectedVersion: options.expectedVersion }
            : {}),
          ...(options?.create !== undefined ? { create: options.create } : {}),
          ...(options?.overwrite !== undefined ? { overwrite: options.overwrite } : {}),
        },
        signal,
      );
      return unwrapFsRpcOutcome(outcome);
    } catch (error) {
      classifyTransportError(error, path, signal);
    }
  }

  async readStream(path: FsPath, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    const harnessId = this.requireHarnessId(path);
    this.assertKnownHarnessIfCatalogSynced(harnessId, path);
    try {
      return await this.getClient(harnessId).rpc.readStream({ path }, signal);
    } catch (error) {
      classifyTransportError(error, path, signal);
    }
  }

  async writeStream(
    path: FsPath,
    stream: ReadableStream<Uint8Array>,
    signal?: AbortSignal,
  ): Promise<FsWriteResult> {
    const harnessId = this.requireHarnessId(path);
    this.assertKnownHarnessIfCatalogSynced(harnessId, path);
    try {
      const outcome = await this.getClient(harnessId).rpc.writeStream({ path }, stream, signal);
      return unwrapFsRpcOutcome(outcome);
    } catch (error) {
      classifyTransportError(error, path, signal);
    }
  }

  async readDir(
    path: FsPath,
    options?: FsReadDirOptions,
    signal?: AbortSignal,
  ): Promise<FsReadDirResult> {
    const harnessId = this.requireHarnessId(path);
    this.assertKnownHarnessIfCatalogSynced(harnessId, path);
    try {
      const outcome = await this.getClient(harnessId).rpc.readDir(
        {
          path,
          ...(options?.maxEntries !== undefined ? { maxEntries: options.maxEntries } : {}),
        },
        signal,
      );
      return unwrapFsRpcOutcome(outcome);
    } catch (error) {
      classifyTransportError(error, path, signal);
    }
  }

  async grep(
    path: FsPath,
    options: Parameters<FsService["grep"]>[1],
    signal?: AbortSignal,
  ): ReturnType<FsService["grep"]> {
    const harnessId = this.requireHarnessId(path);
    this.assertKnownHarnessIfCatalogSynced(harnessId, path);
    try {
      const outcome = await this.getClient(harnessId).rpc.grep({ path, options }, signal);
      return unwrapFsRpcOutcome(outcome);
    } catch (error) {
      classifyTransportError(error, path, signal);
    }
  }

  async glob(
    path: FsPath,
    options: Parameters<FsService["glob"]>[1],
    signal?: AbortSignal,
  ): ReturnType<FsService["glob"]> {
    const harnessId = this.requireHarnessId(path);
    this.assertKnownHarnessIfCatalogSynced(harnessId, path);
    try {
      const outcome = await this.getClient(harnessId).rpc.glob({ path, options }, signal);
      return unwrapFsRpcOutcome(outcome);
    } catch (error) {
      classifyTransportError(error, path, signal);
    }
  }

  async mkdir(path: FsPath, signal?: AbortSignal): Promise<void> {
    const harnessId = this.requireHarnessId(path);
    this.assertKnownHarnessIfCatalogSynced(harnessId, path);
    try {
      const outcome = await this.getClient(harnessId).rpc.mkdir({ path }, signal);
      unwrapFsRpcOutcome(outcome);
    } catch (error) {
      classifyTransportError(error, path, signal);
    }
  }

  async rename(
    from: FsPath,
    to: FsPath,
    options?: { readonly expectedVersion?: string },
    signal?: AbortSignal,
  ): Promise<{ readonly path: FsPath; readonly version?: string }> {
    const fromHarnessId = this.requireHarnessId(from);
    const toHarnessId = this.requireHarnessId(to);
    if (fromHarnessId !== toHarnessId) {
      throw new FsError(
        FsCrossTargetError.create({ from, to }),
        `Cannot rename across different harnesses: '${fromHarnessId}' -> '${toHarnessId}'`,
      );
    }
    this.assertKnownHarnessIfCatalogSynced(fromHarnessId, from);
    try {
      const outcome = await this.getClient(fromHarnessId).rpc.rename(
        {
          from,
          to,
          ...(options?.expectedVersion !== undefined
            ? { expectedVersion: options.expectedVersion }
            : {}),
        },
        signal,
      );
      return unwrapFsRpcOutcome(outcome);
    } catch (error) {
      classifyTransportError(error, from, signal);
    }
  }

  async delete(
    path: FsPath,
    options?: { readonly recursive?: boolean },
    signal?: AbortSignal,
  ): Promise<boolean> {
    const harnessId = this.requireHarnessId(path);
    this.assertKnownHarnessIfCatalogSynced(harnessId, path);
    try {
      const outcome = await this.getClient(harnessId).rpc.delete(
        {
          path,
          ...(options?.recursive !== undefined ? { recursive: options.recursive } : {}),
        },
        signal,
      );
      return unwrapFsRpcOutcome(outcome);
    } catch (error) {
      classifyTransportError(error, path, signal);
    }
  }

  async *watch(targets: readonly FsWatchTarget[], signal?: AbortSignal): AsyncIterable<FsWatchEvent> {
    if (targets.length === 0) return;
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException("Aborted", "AbortError");
    }

    const byHarness = new Map<HarnessId, CompiledWatchTarget[]>();
    for (const target of targets) {
      const harnessId = this.requireHarnessId(target.path);
      this.assertKnownHarnessIfCatalogSynced(harnessId, target.path);
      let list = byHarness.get(harnessId);
      if (!list) {
        list = [];
        byHarness.set(harnessId, list);
      }
      list.push({ target, excludeRules: compileExcludeRules(target.exclude) });
    }

    const queue: FsWatchEvent[] = [];
    let failure: unknown = undefined;
    let hasFailure = false;
    let wake: (() => void) | undefined;
    const notify = () => {
      const fn = wake;
      wake = undefined;
      fn?.();
    };

    const unsubs: Array<() => void> = [];
    for (const [harnessId, compiledTargets] of byHarness) {
      const mux = this.getOrCreateMux(harnessId);
      const unsub = mux.addSubscriber({
        targets: compiledTargets,
        push: (event) => {
          queue.push(event);
          notify();
        },
        fail: (err) => {
          if (!hasFailure) {
            hasFailure = true;
            failure = err;
            notify();
          }
        },
      });
      unsubs.push(unsub);
    }

    const onAbort = () => notify();
    signal?.addEventListener("abort", onAbort, { once: true });

    try {
      while (!signal?.aborted && !this.disposed) {
        if (queue.length > 0) {
          yield queue.shift()!;
          continue;
        }
        if (hasFailure) {
          throw failure;
        }
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
      if (signal?.aborted) {
        throw signal.reason ?? new DOMException("Aborted", "AbortError");
      }
    } finally {
      signal?.removeEventListener("abort", onAbort);
      for (const unsub of unsubs) unsub();
    }
  }

  private getOrCreateMux(harnessId: HarnessId): HarnessWatchMux {
    let mux = this.watchMuxes.get(harnessId);
    if (!mux) {
      mux = new HarnessWatchMux({
        harnessId,
        getClient: () => this.getClient(harnessId),
        isGatewayOnline: () => this.gateway.connected?.value ?? true,
        gateway: this.gateway,
        resubscribeDebounceMs: this.resubscribeDebounceMs,
        reconnectInitialDelayMs: this.reconnectInitialDelayMs,
        reconnectMaxDelayMs: this.reconnectMaxDelayMs,
        onEmpty: () => {
          if (this.watchMuxes.get(harnessId) === mux) {
            this.watchMuxes.delete(harnessId);
          }
        },
      });
      this.watchMuxes.set(harnessId, mux);
    }
    return mux;
  }
}

export const useHarnessFsProvider = defineSetup((options: HarnessFsProviderOptions = {}) => {
  const fs = inject(FsService);
  const gateway = inject(UiGatewayService);
  const provider = new HarnessFsProvider(gateway, options);
  onScopeDispose(() => provider.dispose());
  fs.useProvider(provider);
});

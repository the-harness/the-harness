import { canonicalClass, latestClass } from "@harness/hot";
import {
  computed,
  effectScope,
  onScopeDispose,
  pauseTracking,
  resetTracking,
  shallowRef,
  type ComputedRef,
  type EffectScope,
  type ShallowRef,
  type WatchHandle,
} from "reactivity";
import { getOrCreate } from "./collections.ts";
import { collectingInits, currentSetup, scheduleInit, type InitTask } from "./init.ts";
import { createSetup, SETUP_NOT_READY, type SetupRecord } from "./setup.ts";
import { stopUntracked, trackSetupDependency, untracked } from "./tracking.ts";
import {
  attemptRecovery,
  beginTransaction,
  collectErrors,
  commitTransaction,
  logged,
  rollbackTransaction,
  throwErrors,
} from "./transaction.ts";
import { liveRoots, pauseWatchers, watchSync } from "./updates.ts";
import {
  Descriptor,
  isSameDescriptor,
  toServiceIdentifier,
  type AbstractServiceConstructor,
  type ServiceConstructor,
  type ServiceIdentifier,
} from "./descriptors.ts";
import {
  InstantiationService,
  normalizeServiceEntry,
  runInInjectionContext,
  type InjectionContext,
  type ServiceEntries,
} from "./instantiation.ts";

type Entry = readonly [ServiceIdentifier<unknown>, Descriptor<unknown>];


export class CyclicDependencyError extends Error {
  readonly path: readonly string[];

  constructor(path: readonly string[]) {
    super(`cyclic dependency between services: ${path.join(" -> ")}`);
    this.name = "CyclicDependencyError";
    this.path = path;
  }
}

export interface ScopeOptions {
  readonly id?: string;
}

export abstract class CurrentScope {
  abstract readonly id: string;
  abstract readonly parent: CurrentScope | undefined;
  abstract createChild(options?: ScopeOptions): Scope;
}





const MISSING = Symbol("missing service");

type Dependency = readonly [ServiceIdentifier<unknown>, unknown];




interface ServiceNode {
  readonly instance: ComputedRef<unknown>;
  watcher?: WatchHandle;
  // The current instance and what it was built from.
  built?: {
    readonly descriptor: Descriptor<unknown>;
    readonly ctor: Function;
    readonly deps: readonly Dependency[];
    readonly instance: unknown;
    readonly scope: EffectScope;
    readonly ready?: Promise<void>;
    readonly settled: ShallowRef<boolean>;
  };
}


const resolving: Array<{ readonly scope: Scope; readonly id: ServiceIdentifier<unknown> }> = [];
let nextChildId = 0;

function serviceName(id: ServiceIdentifier<unknown>): string {
  return id.name || "<anonymous>";
}

// Keep transaction closures outside _createNode's computed context and clear refs before stopping
// prevScope so unformatted DOMException stacks from abort() cannot retain old generations.
function logNodeReplacement(
  node: ServiceNode,
  prevBuilt: ServiceNode["built"],
  serviceScope: EffectScope,
): void {
  let target: ServiceNode | undefined = node;
  let prev = prevBuilt;
  let nextScope: EffectScope | undefined = serviceScope;
  logged({
    undo: () => {
      const n = target;
      const p = prev;
      const s = nextScope;
      target = undefined;
      prev = undefined;
      nextScope = undefined;
      if (n !== undefined) n.built = p;
      stopUntracked(s);
    },
    commit: () => {
      const prevScope = prev?.scope;
      target = undefined;
      prev = undefined;
      nextScope = undefined;
      stopUntracked(prevScope);
    },
  });
}

type CreateInstance = (ctor: ServiceConstructor, args: unknown[]) => any;

class ScopeInstantiationService extends InstantiationService {

  constructor(private readonly create: CreateInstance) {
    super();
  }

  override createInstance(ctor: ServiceConstructor, ...args: unknown[]) {
    return this.create(ctor, args);
  }
}

class ScopeCurrentScope extends CurrentScope {

  constructor(private readonly scope: Scope) {
    super();
  }

  override get id(): string {
    return this.scope.id;
  }

  override get parent(): CurrentScope | undefined {
    return this.scope.parent?._currentScope;
  }

  override createChild(options?: ScopeOptions): Scope {
    return this.scope.createChild(options);
  }
}

export class Scope {
  readonly parent: Scope | undefined;
  private readonly _children = new Map<string, Scope>();
  readonly children: ReadonlyMap<string, Scope> = this._children;

  /** @internal */
  readonly _effectScope: EffectScope;
  // The setup whose provide last wrote each slot; replacements keep it.
  private readonly _owners = new Map<ServiceIdentifier<unknown>, SetupRecord>();
  private readonly _slots = new Map<
    ServiceIdentifier<unknown>,
    ShallowRef<Descriptor<unknown> | undefined>
  >();
  private readonly _nodes = new Map<ServiceIdentifier<unknown>, ServiceNode>();
  private readonly _setupWatchers: SetupRecord[] = [];
  private readonly _instanceInits = new Set<Promise<void>>();
  private readonly _instantiation: ScopeInstantiationService;
  /** @internal */
  readonly _currentScope = new ScopeCurrentScope(this);
  private _disposed = false;

  private constructor(readonly id: string, parent?: Scope) {
    this.parent = parent;
    this._effectScope = parent ? parent._effectScope.run(() => effectScope())! : effectScope(true);
    this._effectScope.run(() => onScopeDispose(() => this.dispose()));
    this._instantiation = this._createInstantiation(this._effectScope);
  }

  static createRoot(options: ScopeOptions = {}): Scope {
    const root = new Scope(options.id ?? "root");
    liveRoots.add(root);
    return root;
  }

  get isRoot(): boolean {
    return this.parent === undefined;
  }

  get root(): Scope {
    return this.parent?.root ?? this;
  }

  get isDisposed(): boolean {
    return this._disposed;
  }

  get<T>(rawId: AbstractServiceConstructor<T>): T {
    this._assertNotDisposed();
    const id = toServiceIdentifier(rawId, "scope.get()");
    const builtin = this._builtin(id);
    if (builtin !== undefined) return builtin as T;
    const owner = this._resolveOwner(id);
    if (owner === undefined) {
      throw new Error(`unknown service '${serviceName(id)}'`);
    }
    const start = resolving.findIndex((frame) => frame.scope === owner && frame.id === id);
    if (start !== -1) {
      const path = resolving.slice(start).map((frame) => serviceName(frame.id));
      throw new CyclicDependencyError([...path, serviceName(id)]);
    }
    const node = owner._nodes.get(id)!;
    return trackSetupDependency(() => node.instance.value) as T;
  }

  getOptional<T>(rawId: AbstractServiceConstructor<T>): T | undefined {
    this._assertNotDisposed();
    const id = toServiceIdentifier(rawId, "scope.getOptional()");
    if (this._builtin(id) === undefined && this._resolveOwner(id) === undefined) return undefined;
    return this.get(rawId);
  }

  run<T>(fn: () => T): T {
    this._assertNotDisposed();
    return this._effectScope.run(() => runInInjectionContext(this, fn))!;
  }

  setup(fn: () => void): void {
    this._assertNotDisposed();
    this._setupWatchers.push(createSetup(this, fn, undefined));
  }

  onDispose(fn: () => void): void {
    this._assertNotDisposed();
    this._effectScope.run(() => onScopeDispose(fn));
  }

  async ready(): Promise<void> {
    this._assertNotDisposed();
    const awaited = new Set<Promise<void>>();
    for (;;) {
      const pending = this._inits().filter((init) => !awaited.has(init));
      if (pending.length === 0) return;
      for (const init of pending) awaited.add(init);
      await Promise.all(pending);
      this._assertNotDisposed();
    }
  }

  // Initializations of the services, setups and instances of this scope and its descendants.
  private _inits(): Promise<void>[] {
    const inits = [...this._instanceInits];
    const visit = (record: SetupRecord): void => {
      if (record.ready !== undefined) inits.push(record.ready);
      for (const child of record.children) visit(child);
    };
    for (const node of this._nodes.values()) if (node.built?.ready) inits.push(node.built.ready);
    for (const record of this._setupWatchers) visit(record);
    for (const child of this._children.values()) inits.push(...child._inits());
    return inits;
  }

  createInstance<Ctor extends ServiceConstructor<any>>(
    ctor: Ctor,
    ...args: ConstructorParameters<Ctor>
  ): InstanceType<Ctor> {
    this._assertNotDisposed();
    return this._instantiation.createInstance(ctor, ...args);
  }

  createChild(options: ScopeOptions = {}): Scope {
    this._assertNotDisposed();
    const id = options.id ?? this._nextGeneratedId();
    if (this._children.has(id)) {
      throw new Error(`scope '${this.id}' already has a child with id '${id}'`);
    }
    const child = new Scope(id, this);
    this._children.set(id, child);
    return child;
  }

  // `provide(impl)` registers under the base class of `impl`; `provide(id, impl)` under `id`.
  provide<T>(
    ...entry:
      | [impl: ServiceConstructor<T> | Descriptor<T>]
      | [id: AbstractServiceConstructor<T>, impl: ServiceConstructor<T> | Descriptor<T>]
  ): void {
    this.provideAll([entry.length === 1 ? entry[0] : entry]);
  }

  provideAll(entries: ServiceEntries): void {
    this._assertNotDisposed();
    untracked(() => this._provide(entries.map(normalizeServiceEntry)));
  }

  /**
   * @internal Puts `descriptor` in the slot of a registered `id`, keeping its owner. A new
   * descriptor object makes the node recompute, which rebuilds it if the class version changed.
   */
  _replace(id: ServiceIdentifier<unknown>, descriptor: Descriptor<unknown>): void {
    this._assertNotDisposed();
    untracked(() => this._transact(() => this._setSlot(this._slot(id), descriptor)));
  }

  private _provide(entries: readonly Entry[]): void {
    // The last entry for an id wins.
    const last = new Map<ServiceIdentifier<unknown>, Descriptor<unknown>>();
    for (const [id, descriptor] of entries) {
      const prev = last.get(id);
      if (prev !== undefined && prev.ctor !== descriptor.ctor) {
        throw new Error(
          `Duplicate service identifier "${id.name}" with different implementations in provideAll()`,
        );
      }
      last.set(id, descriptor);
    }
    // A setup owns what it provides into its own scope; services it triggers manage their own.
    const owner = currentSetup()?.host === this ? currentSetup() : undefined;
    if (owner !== undefined) {
      // The first provide of an id in a setup tree's run wins, so a preset picks implementations
      // before super.setup() provides the defaults, and re-runs never swap them back and forth.
      for (const [id, descriptor] of [...last]) {
        const chosen = owner.claimed.get(id);
        if (chosen === undefined) {
          for (let cur: SetupRecord | undefined = owner; cur?.host === this; cur = cur.parent) {
            cur.claimed.set(id, descriptor);
          }
          owner.collecting.add(id);
          continue;
        }
        // A more specific implementation arriving after a default was meant to override it.
        if (descriptor.ctor !== chosen.ctor && descriptor.ctor.prototype instanceof chosen.ctor) {
          console.warn(
            `useServices(): ${serviceName(id)} is already provided as ${chosen.ctor.name}, so ${descriptor.ctor.name} is ignored; provide it before the default`,
          );
        }
        last.delete(id);
      }
      if (last.size === 0) return;
    }
    const claim = (): void => {
      for (const id of last.keys()) this._setOwner(id, owner);
    };
    const changed = [...last].filter(([id, descriptor]) => {
      const current = this._slots.get(id)?.value;
      return current === undefined || !isSameDescriptor(current, descriptor);
    });
    if (changed.length === 0) {
      claim();
      return;
    }
    this._transact(() => {
      const added: ServiceIdentifier<unknown>[] = [];
      for (const [id, descriptor] of changed) {
        const slot = this._slot(id);
        if (!this._nodes.has(id)) {
          added.push(id);
          this._createNode(id);
          logged({ undo: () => this._removeNode(id) });
        }
        this._setSlot(slot, descriptor);
      }
      for (const id of added) this._watchNode(id);
      claim();
    });
  }

  // Watchers are paused while the change is made, so dependents recompute once against all of it.
  private _transact(change: () => void, except?: WatchHandle): void {
    const watchers = pauseWatchers([this], except);
    beginTransaction();
    try {
      change();
      for (const watcher of watchers) watcher.resume();
    } catch (error) {
      rollbackTransaction();
      for (const watcher of watchers) attemptRecovery(() => watcher.resume());
      throw error;
    }
    throwErrors(commitTransaction());
  }

  unprovide<T>(rawId: AbstractServiceConstructor<T>): void {
    this._assertNotDisposed();
    const id = toServiceIdentifier(rawId, "scope.unprovide()");
    untracked(() => this._unprovide(id));
  }

  private _setOwner(id: ServiceIdentifier<unknown>, owner: SetupRecord | undefined): void {
    const prev = this._owners.get(id);
    if (owner === undefined) this._owners.delete(id);
    else this._owners.set(id, owner);
    logged({ undo: () => (prev === undefined ? this._owners.delete(id) : this._owners.set(id, prev)) });
  }

  private _setSlot(slot: ShallowRef<Descriptor<unknown> | undefined>, value: Descriptor<unknown> | undefined): void {
    const prev = slot.value;
    // Logged first: the write synchronously runs effects whose own entries must be undone before it.
    logged({ undo: () => void (slot.value = prev) });
    slot.value = value;
  }

  /** @internal */
  transferOwned(id: ServiceIdentifier<unknown>, from: SetupRecord, to: SetupRecord): void {
    if (this._owners.get(id) === from) this._owners.set(id, to);
  }

  /** @internal */
  releaseOwned(id: ServiceIdentifier<unknown>, record: SetupRecord): void {
    if (this._owners.get(id) === record) this.unprovide(id as AbstractServiceConstructor<unknown>);
  }

  private _unprovide(id: ServiceIdentifier<unknown>): void {
    const slot = this._slots.get(id);
    const prev = slot?.value;
    if (slot === undefined || prev === undefined) {
      this._owners.delete(id);
      return;
    }
    const node = this._nodes.get(id);
    this._transact(() => {
      // Publishing the fallback can register the same class family under a new owner.
      this._setOwner(id, undefined);
      this._setSlot(slot, undefined);
      if (node !== undefined) {
        logged({
          commit: () => {
            if (this._nodes.get(id) === node && slot.value === undefined) this._removeNode(id);
          },
        });
      }
    }, node?.watcher);
  }

  dispose(): void {
    if (this._disposed) {
      return;
    }
    this._disposed = true;
    liveRoots.delete(this);
    this.parent?._children.delete(this.id);
    const children = [...this._children.values()].reverse();
    this._children.clear();
    const setupWatchers = [...this._setupWatchers].reverse();
    this._setupWatchers.length = 0;
    const nodes = [...this._nodes.values()].reverse();
    // Every cleanup is attempted; the first failure is raised once all ran.
    const errors = collectErrors(
      [
        ...children.map((child) => () => child.dispose()),
        ...setupWatchers.flatMap((record) => [() => record.watcher.stop(), () => record.scope?.stop()]),
        ...nodes.flatMap((node) => [() => node.watcher?.stop(), () => node.built?.scope.stop()]),
        () => {
          this._nodes.clear();
          this._slots.clear();
          this._owners.clear();
          this._effectScope.stop();
        },
      ],
      (cleanup) => cleanup(),
    );
    if (errors.length > 0) throw errors[0];
  }

  /** @internal */
  getDescriptor(id: ServiceIdentifier<unknown>): Descriptor<unknown> | undefined {
    return this._slots.get(id)?.value;
  }

  /** @internal Services of this scope and its descendants registered with a class of `family`. */
  _registrations(family: Function): Array<readonly [Scope, ServiceIdentifier<unknown>, Descriptor<unknown>]> {
    const found: Array<readonly [Scope, ServiceIdentifier<unknown>, Descriptor<unknown>]> = [];
    for (const [id, slot] of this._slots) {
      if (slot.value !== undefined && canonicalClass(slot.value.ctor) === family) found.push([this, id, slot.value]);
    }
    for (const child of this._children.values()) found.push(...child._registrations(family));
    return found;
  }

  private _createNode(id: ServiceIdentifier<unknown>): void {
    const slot = this._slot(id);
    const instance = computed(() => {
      const descriptor = slot.value;
      if (descriptor === undefined) {
        return undefined;
      }
      const node = this._nodes.get(id)!;
      const ctor = latestClass(descriptor.ctor);
      // Construction is a function of the descriptor, the class version and the resolved
      // dependencies: a recompute with all of them unchanged (e.g. a slot written and then
      // restored by a rollback) keeps the instance.
      const built = node.built;
      if (
        built !== undefined &&
        built.descriptor === descriptor &&
        built.ctor === ctor &&
        built.deps.every(([depId, value]) => this._tryGet(depId) === value)
      ) {
        return built.instance;
      }

      const serviceScope = this._effectScope.run(() => effectScope())!;
      const deps: Dependency[] = [];
      const injectionContext = this._instantiationContext(this._createInstantiation(serviceScope), deps);

      resolving.push({ scope: this, id });
      let next: unknown;
      let initTasks: InitTask[];
      try {
        [next, initTasks] = collectingInits(undefined, () =>
          serviceScope.run(() =>
            untracked(() =>
              runInInjectionContext(injectionContext, () => new ctor(...descriptor.staticArguments)),
            ),
          ),
        );
      } catch (error) {
        // The previous instance stays until a replacement exists (#333).
        attemptRecovery(() => stopUntracked(serviceScope));
        throw error;
      } finally {
        resolving.pop();
      }
      const prevBuilt = node.built;
      const ready = scheduleInit(
        serviceScope,
        initTasks,
        deps.map(([depId]) => this._resolveOwner(depId)?._nodes.get(depId)?.built?.ready),
      );
      const settled = shallowRef(ready === undefined);
      void ready?.then(
        () => {
          if (serviceScope.active) settled.value = true;
        },
        () => {},
      );
      node.built = { descriptor, ctor, deps, instance: next, scope: serviceScope, ready, settled };
      logNodeReplacement(node, prevBuilt, serviceScope);
      return next;
    });

    this._nodes.set(id, { instance });
  }

  private _tryGet(id: ServiceIdentifier<unknown>): unknown {
    try {
      return this.get(id);
    } catch {
      return MISSING;
    }
  }

  // Dropped first, so a cleanup that throws leaves no stale node behind.
  private _removeNode(id: ServiceIdentifier<unknown>): void {
    const node = this._nodes.get(id);
    this._nodes.delete(id);
    node?.watcher?.stop();
    stopUntracked(node?.built?.scope);
  }

  private _watchNode(id: ServiceIdentifier<unknown>): void {
    const node = this._nodes.get(id)!;
    const [watcher, firstError] = watchSync(this._effectScope, () => void node.instance.value);
    node.watcher = watcher;
    if (firstError !== undefined) throw firstError.error;
  }

  /** @internal */
  _createInstantiation(targetScope: EffectScope): ScopeInstantiationService {
    const instantiation = new ScopeInstantiationService((ctor, args) => {
      this._assertNotDisposed();
      if (!targetScope.active) {
        throw new Error(`cannot create an instance for a disposed service in scope '${this.id}'`);
      }
      const instanceScope = effectScope(true);
      const injectionContext = this._instantiationContext(this._createInstantiation(instanceScope));
      let instance: unknown;
      let initTasks: InitTask[];
      try {
        [instance, initTasks] = instanceScope.run(() =>
          collectingInits(currentSetup(), () =>
            untracked(() =>
              runInInjectionContext(injectionContext, () => new (latestClass(ctor))(...args)),
            ),
          ),
        )!;
      } catch (error) {
        attemptRecovery(() => stopUntracked(instanceScope));
        throw error;
      }
      if (!targetScope.active) {
        attemptRecovery(() => stopUntracked(instanceScope));
        return instance;
      }
      targetScope.run(() => onScopeDispose(() => stopUntracked(instanceScope)));
      const ready = scheduleInit(instanceScope, initTasks);
      if (ready !== undefined) {
        this._instanceInits.add(ready);
        const cleanup = () => this._instanceInits.delete(ready);
        void ready.then(cleanup, cleanup);
      }
      return instance;
    });
    return instantiation;
  }

  // For a service constructor, `use` records its resolutions, tracked by the computed building it,
  // so that providing a service it found missing changes the construction too. A setup only runs
  // once the services it injects are initialized.
  /** @internal */
  _instantiationContext(
    instantiation: InstantiationService,
    use?: Dependency[] | "setup",
  ): InjectionContext {
    const resolve = (depId: ServiceIdentifier<unknown>, optional: boolean): unknown => {
      if (depId === (InstantiationService as ServiceIdentifier<unknown>)) return instantiation;
      if (!Array.isArray(use)) {
        const value = optional ? this.getOptional(depId) : this.get(depId);
        if (use === "setup" && !this._settled(depId)) throw SETUP_NOT_READY;
        return value;
      }
      const deps = use;
      resetTracking();
      try {
        const value = optional ? this.getOptional(depId) : this.get(depId);
        deps.push([depId, value === undefined ? MISSING : value]);
        return value;
      } catch (error) {
        deps.push([depId, MISSING]);
        throw error;
      } finally {
        pauseTracking();
      }
    };
    return {
      get: <T>(depId: ServiceIdentifier<T>) => resolve(depId, false) as T,
      getOptional: <T>(depId: ServiceIdentifier<T>) => resolve(depId, true) as T | undefined,
    };
  }

  // Whether the initialization of the service resolved for `id` has settled, tracked by the setup.
  private _settled(id: ServiceIdentifier<unknown>): boolean {
    const settled = this._resolveOwner(id)?._nodes.get(id)?.built?.settled;
    return settled === undefined || trackSetupDependency(() => settled.value);
  }

  private _builtin(id: ServiceIdentifier<unknown>): unknown {
    if (id === (InstantiationService as ServiceIdentifier<unknown>)) return this._instantiation;
    if (id === (CurrentScope as ServiceIdentifier<unknown>)) return this._currentScope;
    return undefined;
  }

  private _slot(id: ServiceIdentifier<unknown>): ShallowRef<Descriptor<unknown> | undefined> {
    return getOrCreate(this._slots, id, () => shallowRef(undefined));
  }

  // Reading the slot of a missing service too, so providing it later re-runs the reader.
  private _resolveOwner(id: ServiceIdentifier<unknown>): Scope | undefined {
    const slot = this._slot(id);
    return trackSetupDependency(() => slot.value) !== undefined ? this : this.parent?._resolveOwner(id);
  }

  /** @internal */
  _collectWatchers(): WatchHandle[] {
    const watchers: WatchHandle[] = [];
    const visit = (record: SetupRecord): void => {
      // A nested setup in its first run has no handle yet.
      if (record.watcher !== undefined) watchers.push(record.watcher);
      for (const child of record.children) visit(child);
    };
    const collect = (scope: Scope): void => {
      for (const node of scope._nodes.values()) {
        if (node.watcher !== undefined) watchers.push(node.watcher);
      }
      for (const record of scope._setupWatchers) visit(record);
      for (const child of scope._children.values()) collect(child);
    };
    collect(this);
    return watchers;
  }

  private _nextGeneratedId(): string {
    let id = `scope-${++nextChildId}`;
    while (this._children.has(id)) {
      id = `scope-${++nextChildId}`;
    }
    return id;
  }

  private _assertNotDisposed(): void {
    if (this._disposed) {
      throw new Error(`scope '${this.id}' has been disposed`);
    }
  }
}

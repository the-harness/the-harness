```ts
inject<T>(id: AbstractServiceConstructor<T>): T // synchronously resolves a service instance and tracks it as a dependency during service construction, createInstance, or scope.run/setup
optionalInject<T>(id: AbstractServiceConstructor<T>): T | undefined // synchronously resolves an optional service; returns undefined if unregistered, still throws if registered but construction fails
withoutInjectionContext<T>(fn: () => T): T // runs fn with the ambient injection stack suspended (e.g. for HookSlot callbacks so they cannot inject from an enclosing setup)
createDescriptor<Ctor extends ServiceConstructor<any>>(ctor: Ctor, ...staticArguments: ConstructorParameters<Ctor>): Descriptor<InstanceType<Ctor>>
replaceService<T>(prevCtor: ServiceConstructor<T>, nextCtor: ServiceConstructor<T>): number // marks nextCtor as the latest version of prevCtor's class family, replaces implementations across all scopes while preserving static arguments, and cascades recomputation
useSetup(fn: () => void): void // nests a setup inside a running setup: tracks dependencies independently and reruns on its own; rebuilt when outer setup reruns, preserving existing instances for re-provided services
defineSetup<Args extends unknown[]>(fn: (...args: Args) => void): (...args: Args) => void // defines a setup unit: each call is equivalent to useSetup(() => fn(...args)); throws outside setup; preserves function identity across HMR and only reruns units using changed code
useSetupOverride<Args extends unknown[]>(target: (...args: Args) => void, override: (original: (...args: Args) => void, ...args: Args) => void): void // intercepts calls to a defineSetup unit within the current setup and its nested setups; outer/earlier overrides wrap inner/later ones
onServiceInit(fn: () => void | Promise<void>): void // registers an async init callback during service construction or setup, executed in dependency topological order after the construction transaction commits
useServices(entries: ServiceEntries): void // calls provideAll on the running setup's Scope, attributing the services to that setup; within one run of a setup and the nested setups it starts, the first provide of an id wins and later ones are ignored (provide an override before calling the setup that provides the default; a later subclass logs a warning)
trackSetupDependency<T>(read: () => T): T // records reactive reads inside read as dependencies of the current setup so it reruns on change; equivalent to calling read directly outside setup

type ServiceEntry =
  | ServiceConstructor<any>
  | Descriptor<any>
  | readonly [ServiceIdentifier<any>, ServiceConstructor<any> | Descriptor<any>];

interface ScopeOptions {
  readonly id?: string;
}class Scope {
  static createRoot(options?: ScopeOptions): Scope; // creates an independent root scope (multiple allowed)
  readonly id: string;
  readonly parent: Scope | undefined;
  readonly root: Scope; // owning root scope; returns this on root
  readonly isRoot: boolean;
  readonly isDisposed: boolean;
  readonly children: ReadonlyMap<string, Scope>; // child scopes managed via createChild and dispose
  get<T>(id: AbstractServiceConstructor<T>): T; // reads a top-level Base Service instance from this scope or an ancestor (supports reactive tracking)
  getOptional<T>(id: AbstractServiceConstructor<T>): T | undefined; // same as get, but returns undefined when unregistered
  run<T>(fn: () => T): T; // runs fn in this scope's EffectScope and injection context
  setup(fn: () => void): void; // runs use* bindings in a managed child EffectScope; waits for injected services' onServiceInit (aborts current pass and reruns upon completion); tears down and rebinds only when injected services, HMR modules, called HookSlot handlers, or trackSetupDependency values change (other reactive reads are untracked); services provided here belong to this setup and are removed if no longer provided on rerun; InstantiationService instances created here are disposed with the pass
  onDispose(fn: () => void): void; // registers a cleanup callback triggered when this scope stops
  ready(): Promise<void>; // waits for onServiceInit of all services, setups (including nested), and instances in this scope and its descendants
  createChild(options?: ScopeOptions): Scope; // creates a nested child scope inheriting ancestors and constructing own services in DAG order
  createInstance<Ctor extends ServiceConstructor<any>>(ctor: Ctor, ...args: ConstructorParameters<Ctor>): InstanceType<Ctor>; // constructs using the latest version in the class family
  provide<T>(...entry: [impl: ServiceConstructor<T> | Descriptor<T>] | [id: AbstractServiceConstructor<T>, impl: ServiceConstructor<T> | Descriptor<T>]): void; // service ID defaults to impl's base class (first family version for identity, latest for construction); updates service, disposes affected old instances, and cascades DAG recomputation; no-op if constructor and plain-data static args are unchanged
  provideAll(entries: ServiceEntries): void;
  unprovide<T>(id: AbstractServiceConstructor<T>): void; // removes a service and runs cleanup (throws if still strongly depended upon)
  dispose(): void; // disposes child scopes, setup bindings, services, and EffectScope in reverse order, throwing the first error after attempting all cleanups
}

abstract class CurrentScope {
  abstract readonly id: string;
  abstract readonly parent: CurrentScope | undefined; // parent scope ID (undefined for root scope)
  abstract createChild(options?: ScopeOptions): Scope; // lets services create child scopes under the current scope without exposing get/provide/dispose
}

abstract class InstantiationService {
  abstract createInstance<Ctor extends ServiceConstructor<any>>(ctor: Ctor, ...args: ConstructorParameters<Ctor>): InstanceType<Ctor>;
}
```

```ts
class OrderedList<T> {
  readonly values: readonly T[]; // entries in setup order; registrations from a re-run setup keep their position
  readonly size: number;
  at(index: number): T | undefined;
  add(value: T): void; // requires an active EffectScope; unregisters on dispose; entries added outside a setup keep arrival order after setup-owned ones
  clear(): void;
}

class OrderedMap<K, V> {
  readonly size: number;
  get(key: K): V | undefined;
  has(key: K): boolean;
  set(key: K, value: V): void; // same slot guarantees as OrderedList.add
  delete(key: K): boolean;
  clear(): void;
  keys(): IterableIterator<K>;
  values(): IterableIterator<V>;
  entries(): IterableIterator<[K, V]>; // iteration follows setup order
  forEach(callback: (value: V, key: K) => void): void;
}
```

```ts
// @harness/di/vite
DiHmrPlugin(options: DiHmrPluginOptions): Plugin // HMR: on module re-execution, rebuilds its classes via replaceService (other replaced classes forward their previous prototype to the new one, so existing instances run the new version) and only re-executes importers that use them outside inject/createDescriptor; server exported functions forward stably to the latest implementation; client exports re-execute only importers that reference changed export names (and untracked importers such as Vue components); updates that re-execute the HMR runtime (@harness/di, @harness/hot) trigger a full reload

interface DiHmrPluginOptions {
  readonly include: (id: string, consumer: "client" | "server") => boolean; // modules to instrument (required); modules holding state depended on by others (e.g. registries) should be excluded so their updates re-execute importers instead
}
```

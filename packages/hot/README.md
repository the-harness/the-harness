```ts
relateClassVersions(prev: Function, next: Function): void // records that next and prev belong to the same class family (without changing the latest version)
registerClassVersion(prev: Function, next: Function): void // records next as the latest version of prev's class family
canonicalClass<T extends Function>(ctor: T): T // first version in the class family, used as a stable identity
latestClass<T extends Function>(ctor: T): T // latest applied version in the class family, used for construction; unapplied versions also resolve to it
beginModuleEvaluation(id: string, update?: boolean): void // called by HMR instrumentation at module body start; when update is true, begins staging registry side effects
endModuleEvaluation(id: string): void
currentModuleEvaluation(): ModuleEvaluation | undefined // currently executing instrumented module body; each execution yields a distinct object to distinguish evaluations
isLiveModuleEvaluation(evaluation: ModuleEvaluation): boolean // whether this is the latest non-throwing evaluation of its module
applyWithModuleUpdate(apply: () => () => void): void // runs apply immediately, or stages it until an active HMR update is applied (apply returns an undo function)
registerModuleUpdateEffect(key: string, effect: (evaluation: ModuleEvaluation) => () => void): void // attaches an effect to every staged module evaluation, applied and undone alongside other side effects (later registrations with the same key replace earlier ones)
takeModuleUpdateEffects(id: string): Array<() => () => void> // takes staged side effects for this module evaluation (including those added via registerModuleUpdateEffect)

interface ModuleEvaluation {
  readonly module: string;
}
```

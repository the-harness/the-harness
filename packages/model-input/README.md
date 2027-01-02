```ts
// Extensible: hooks are effect-scoped
interface ModelInputHooks {
  readonly build: HookSlot<readonly Message[], Promise<readonly Message[]>>; // before next(): idempotent additions into context.pending against the window; next(): returns window + pending, committing pending for a step; after next(): request-only reshaping
}

interface ModelInputBuildOptions {
  readonly commit?: boolean; // default true
}

// Extensible: presets subclass to change how the window loads (e.g. compaction)
class ModelInput {
  readonly hooks: ModelInputHooks;
  build(signal: AbortSignal, options?: ModelInputBuildOptions): Promise<Message[]>; // runs hooks.build over load(); commit (default true) is reserved for agent loop steps; without it pending is not committed, but idempotent effects (compaction in load(), injections into pending) still apply
  protected load(signal: AbortSignal): Promise<Message[]>; // defaults to the whole committed history
}
```

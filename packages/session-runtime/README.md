```ts
class SessionRuntime {
  readonly id: SessionId;
  lease(): Disposable; // Synchronously holds a Disposable lease inside this session Scope
  useKeepAlive(source: MaybeRefOrGetter<boolean>): void; // Prevents eviction while source is true in the current EffectScope
}

class SessionRuntimeManager {
  readonly hooks: {
    readonly setup: HookSlot<{ readonly id: SessionId; readonly scope: Scope }>; // DI setup per activated session Scope
  };
}
```

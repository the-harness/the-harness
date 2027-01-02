```ts
provideScope(scope: Scope): void // Provide DI Scope to Vue component tree
ScopeProvider: Component<{ readonly scope: Scope }> // Renderless component providing a DI Scope to its slot subtree
useScope(): Scope // Get DI Scope injected into current Vue component tree
useRootScope(): Scope // Get the root DI Scope by walking parent scopes
useService<T>(id: AbstractServiceConstructor<T>): T // Get service instance from current Scope in Vue setup
useOptionalService<T>(id: AbstractServiceConstructor<T>): T | undefined
defineUiSlot<TProps extends object = Record<string, never>>(): UiSlot<TProps>
```

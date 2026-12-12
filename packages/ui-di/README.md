```ts
provideScope(scope: Scope): void // Provide DI Scope to Vue component tree
useScope(): Scope // Get DI Scope injected into current Vue component tree
useService<T>(id: AbstractServiceConstructor<T>): T // Get service instance from current Scope in Vue setup
useOptionalService<T>(id: AbstractServiceConstructor<T>): T | undefined
```

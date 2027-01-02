```ts
plugin: Plugin // oxlint plugin named harness

rules: {
  "no-module-state": Rule; // disallows reassigned module-level let/var, ref/shallowRef/reactive/shallowReactive constants, or mutated Map/Set/WeakMap/WeakSet/array/object constants; modules managing HMR via import.meta.hot are exempt
}
```

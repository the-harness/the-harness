import type { AbstractServiceConstructor, Scope } from "@harness/di";
import { defineComponent, inject as vueInject, provide, type InjectionKey, type PropType } from "vue";

export const scopeKey: InjectionKey<Scope> = Symbol("harness.di.scope");

export function provideScope(scope: Scope): void {
  provide(scopeKey, scope);
}

export const ScopeProvider = defineComponent({
  name: "ScopeProvider",
  props: {
    scope: { type: Object as PropType<Scope>, required: true },
  },
  setup(props, { slots }) {
    provideScope(props.scope);
    return () => slots.default?.();
  },
});

export function useScope(): Scope {
  const scope = vueInject(scopeKey);
  if (scope === undefined) {
    throw new Error("DI Scope provider is missing");
  }
  return scope;
}

export function useRootScope(): Scope {
  let scope = useScope();
  while (scope.parent) scope = scope.parent;
  return scope;
}

export function useService<T>(id: AbstractServiceConstructor<T>): T {
  return useScope().get(id);
}

export function useOptionalService<T>(id: AbstractServiceConstructor<T>): T | undefined {
  const scope = vueInject(scopeKey, undefined);
  if (scope === undefined) {
    return undefined;
  }
  return scope.getOptional(id);
}

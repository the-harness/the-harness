import type { Scope } from "@harness/di";
import { scopeKey } from "@harness/ui-di";

interface ComponentNode {
  readonly provides: Record<symbol, unknown>;
  readonly subTree: unknown;
}

function findScope(node: unknown): Scope | undefined {
  if (!node || typeof node !== "object") return undefined;
  const { component, children } = node as { component?: ComponentNode | null; children?: unknown };
  if (component) {
    if (Object.hasOwn(component.provides, scopeKey)) return component.provides[scopeKey] as Scope;
    return findScope(component.subTree);
  }
  if (!Array.isArray(children)) return undefined;
  for (const child of children) {
    const scope = findScope(child);
    if (scope) return scope;
  }
  return undefined;
}

// The App component provides the root scope below the auth gate, not on the Vue root instance.
export function appScope(): Scope {
  const app = document.querySelector("#app") as Element & {
    __vue_app__: { _instance: ComponentNode };
  };
  const scope = findScope(app.__vue_app__._instance.subTree);
  if (!scope) throw new Error("The App scope is not mounted");
  return scope;
}

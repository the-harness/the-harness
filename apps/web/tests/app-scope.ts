import type { Scope } from "@harness/di";

export function appScope(): Scope {
  const scope = (globalThis as typeof globalThis & { __HARNESS_APP_SCOPE__?: Scope })
    .__HARNESS_APP_SCOPE__;
  if (!scope) throw new Error("The App scope is not mounted");
  return scope;
}

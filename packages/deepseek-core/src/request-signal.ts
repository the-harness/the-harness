import { getCurrentScope, onScopeDispose } from "reactivity";

export function createScopedRequestSignal(): (caller?: AbortSignal) => AbortSignal {
  const lifetime = new AbortController();
  if (getCurrentScope()?.active) {
    onScopeDispose(() => lifetime.abort());
  }
  return (caller) => (caller ? AbortSignal.any([lifetime.signal, caller]) : lifetime.signal);
}

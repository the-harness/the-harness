import { computed, onScopeDispose, shallowRef, watch, type ComputedRef, type ShallowRef } from "vue";

export interface UseCopyActionOptions {
  /** Reactive key representing the current copyable target; changing it resets copied feedback and invalidates in-flight copies. */
  key?: () => unknown;
  /** How long the copied feedback remains active in milliseconds. */
  durationMs?: number;
  /** Invoked when a copy attempt rejects while still current and active. */
  onError?: (error: unknown) => void;
}

export interface UseCopyActionReturn<K = true> {
  readonly copied: ComputedRef<boolean>;
  readonly copiedTag: ShallowRef<K | undefined>;
  run: (action: () => boolean | void | Promise<boolean | void>, tag?: K) => Promise<boolean>;
  copyText: (text: string, tag?: K) => Promise<boolean>;
  reset: () => void;
}

function keysEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
    return a.every((value, index) => Object.is(value, b[index]));
  }
  return false;
}

export function useCopyAction<K = true>(options: UseCopyActionOptions = {}): UseCopyActionReturn<K> {
  const durationMs = options.durationMs ?? 1500;
  const copiedTag = shallowRef<K>();
  let currentToken: symbol | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  const currentKey = () => (options.key ? options.key() : undefined);

  function reset(): void {
    currentToken = undefined;
    clearTimeout(timer);
    timer = undefined;
    copiedTag.value = undefined;
  }

  if (options.key) {
    watch(options.key, reset, { flush: "sync" });
  }

  onScopeDispose(() => {
    disposed = true;
    reset();
  });

  async function run(
    action: () => boolean | void | Promise<boolean | void>,
    tag: K = true as K,
  ): Promise<boolean> {
    const token = Symbol();
    const expectedKey = currentKey();
    currentToken = token;
    const isCurrent = () =>
      !disposed && currentToken === token && keysEqual(currentKey(), expectedKey);

    try {
      const result = await action();
      if (!isCurrent() || result === false) return false;
      copiedTag.value = tag;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!disposed && currentToken === token) {
          copiedTag.value = undefined;
          timer = undefined;
        }
      }, durationMs);
      return true;
    } catch (error) {
      if (isCurrent()) {
        options.onError?.(error);
      }
      return false;
    }
  }

  function copyText(text: string, tag: K = true as K): Promise<boolean> {
    return run(() => navigator.clipboard.writeText(text), tag);
  }

  return {
    copied: computed(() => copiedTag.value !== undefined),
    copiedTag,
    run,
    copyText,
    reset,
  };
}

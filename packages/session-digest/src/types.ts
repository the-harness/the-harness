import { HookSlot } from "@harness/hooks";
import { ExtensibleFields, type FieldKey } from "@harness/variants";
import {
  computed,
  getCurrentScope,
  shallowReactive,
  toRaw,
  watchEffect,
  type ComputedRef,
  type EffectScope,
} from "reactivity";
import {
  deserializeValue,
  disposeHooksSymbol,
  hydrateDerivedSymbol,
  serializeSnapshotSymbol,
  serializeValue,
  type SerializedDigestSnapshot,
} from "./internal.ts";

interface FieldDerivation {
  readonly owner: EffectScope | undefined;
  readonly value: ComputedRef<unknown>;
  readonly stop: () => void;
}

export class SessionDigest extends ExtensibleFields {
  readonly #derived = shallowReactive(new Map<string, unknown>());
  readonly #hooks = new Map<string, HookSlot<void, unknown>>();
  readonly #derivations = shallowReactive(new Map<string, FieldDerivation>());

  hook<TValue>(key: FieldKey<this, TValue>): HookSlot<void, TValue | undefined> {
    let slot = this.#hooks.get(key.name);
    if (slot === undefined) {
      const s = new HookSlot<void, unknown>();
      slot = s;
      this.#hooks.set(key.name, s);
      const owner = getCurrentScope();
      const value = computed(() => {
        const base = super.get(key);
        const result = s.run(undefined, () => base);
        return Object.is(result, base) ? undefined : result;
      });
      const stop = watchEffect(() => {
        const derived = value.value;
        if (derived === undefined) {
          if (this.#derived.has(key.name)) {
            this.#derived.delete(key.name);
          }
        } else if (!Object.is(this.#derived.get(key.name), derived)) {
          this.#derived.set(key.name, derived);
        }
      }, { flush: "sync" });
      this.#derivations.set(key.name, { owner, value, stop });
    }
    return slot as HookSlot<void, TValue | undefined>;
  }

  #getDerived(name: string): unknown {
    // Scope retirement is not reactive. Clearing the stored fallback must still invalidate live readers.
    const stored = this.#derived.get(name);
    const derivation = this.#derivations.get(name);
    return derivation === undefined || derivation.owner?.active === false
      ? stored
      : derivation.value.value;
  }

  override get<TValue>(key: FieldKey<this, TValue>): TValue | undefined {
    const value = this.#getDerived(key.name);
    return value === undefined ? super.get(key) : (value as TValue);
  }

  override has<TValue>(key: FieldKey<this, TValue>): boolean {
    return this.#getDerived(key.name) !== undefined || super.has(key);
  }

  override set<TValue>(key: FieldKey<this, TValue>, value: TValue): this {
    const derivation = toRaw(this.#derivations).get(key.name);
    const hadLiveDerivation = derivation !== undefined && derivation.owner?.active !== false;
    super.set(key, value);
    if (!hadLiveDerivation) {
      this.#derived.delete(key.name);
    }
    return this;
  }

  override delete<TValue>(key: FieldKey<this, TValue>): boolean {
    const hadBase = super.delete(key);
    const hadDerived = this.#derived.delete(key.name);
    return hadDerived || hadBase;
  }

  [disposeHooksSymbol](): void {
    for (const { stop } of this.#derivations.values()) {
      stop();
    }
    this.#derivations.clear();
    this.#hooks.clear();
  }

  [hydrateDerivedSymbol](raw?: Record<string, unknown>): void {
    if (!raw) return;
    for (const [k, v] of Object.entries(raw)) {
      if (v !== undefined) {
        this.#derived.set(k, deserializeValue(v));
      }
    }
  }

  [serializeSnapshotSymbol](): SerializedDigestSnapshot | undefined {
    const base = ExtensibleFields.serialize(this, serializeValue);
    const derived: Record<string, unknown> = {};
    for (const [k, v] of this.#derived) {
      if (v !== undefined) {
        derived[k] = serializeValue(v);
      }
    }
    const hasBase = Object.keys(base).length > 0;
    const hasDerived = Object.keys(derived).length > 0;
    if (!hasBase && !hasDerived) {
      return undefined;
    }
    return {
      base: hasBase ? base : undefined,
      derived: hasDerived ? derived : undefined,
    };
  }
}

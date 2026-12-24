import { getCurrentScope, onScopeDispose, shallowReactive, shallowReadonly, shallowRef, type ShallowRef } from "reactivity";
import { compareSetupSlots, setupSlot } from "./setup.ts";

type Slot = readonly number[] | undefined;

// Index at which a registration claiming `slot` belongs. Slots are kept sorted in the keyed prefix
// and registrations made outside a setup always append, so a binary search over that prefix works.
function slotIndex(slots: readonly Slot[], slot: Slot): number {
  if (slot === undefined) return slots.length;
  let low = 0;
  let high = slots.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const other = slots[middle];
    if (other === undefined) {
      high = middle;
    } else if (compareSetupSlots(other, slot) > 0) {
      high = middle;
    } else {
      low = middle + 1;
    }
  }
  return low;
}

function claim(): Slot {
  if (!getCurrentScope()?.active) {
    throw new Error("Registering into an ordered container requires an active EffectScope");
  }
  return setupSlot();
}

/**
 * A list whose order is the order of the setups that registered into it, not the order in which
 * registrations happened to run. A setup that re-runs (HMR, provider replacement) claims its
 * positions again and its entries return there; code registering entries never orders them itself.
 * Entries added outside a setup keep their arrival order, after every setup-owned entry.
 */
export class OrderedList<T> {
  private readonly items = shallowReactive<T[]>([]);
  private readonly slots: Slot[] = [];
  private readonly view = shallowReadonly(this.items);

  constructor(initial: readonly T[] = []) {
    for (const value of initial) {
      this.items.push(value);
      this.slots.push(undefined);
    }
  }

  /** The live list in setup order; reading it tracks the registrations. */
  get values(): readonly T[] {
    return this.view;
  }

  get size(): number {
    return this.items.length;
  }

  [Symbol.iterator](): IterableIterator<T> {
    return this.items[Symbol.iterator]();
  }

  at(index: number): T | undefined {
    return this.items[index];
  }

  clear(): void {
    this.items.splice(0, this.items.length);
    this.slots.length = 0;
  }

  delete(value: T): boolean {
    const index = this.items.indexOf(value);
    if (index < 0) return false;
    this.items.splice(index, 1);
    this.slots.splice(index, 1);
    return true;
  }

  /** Adds `value` at its setup slot; unregisters it when the registering scope disposes. */
  add(value: T): void {
    const slot = claim();
    const index = slotIndex(this.slots, slot);
    this.items.splice(index, 0, value);
    this.slots.splice(index, 0, slot);
    onScopeDispose(() => {
      this.delete(value);
    });
  }
}

interface MapEntry<K, V> {
  readonly key: K;
  // A re-registration with the same slot replaces the value in place, so the holder stays reactive.
  readonly value: ShallowRef<V>;
}

/**
 * A `Map` keyed by id whose iteration order is the order of the setups that registered the entries,
 * not the order in which registrations happened to run. Same guarantees as `OrderedList`; callers
 * keep using the normal `Map` API and never sort by hand.
 */
export class OrderedMap<K, V> {
  private readonly order = new OrderedList<MapEntry<K, V>>();
  private readonly index = shallowReactive(new Map<K, MapEntry<K, V>>());

  get size(): number {
    return this.order.size;
  }

  get(key: K): V | undefined {
    return this.index.get(key)?.value.value;
  }

  has(key: K): boolean {
    return this.index.has(key);
  }

  *keys(): IterableIterator<K> {
    for (const entry of this.order) yield entry.key;
  }

  *values(): IterableIterator<V> {
    for (const entry of this.order) yield entry.value.value;
  }

  *entries(): IterableIterator<[K, V]> {
    for (const entry of this.order) yield [entry.key, entry.value.value];
  }

  [Symbol.iterator](): IterableIterator<[K, V]> {
    return this.entries();
  }

  forEach(callback: (value: V, key: K) => void): void {
    for (const entry of this.order) callback(entry.value.value, entry.key);
  }

  delete(key: K): boolean {
    const entry = this.index.get(key);
    if (entry === undefined) return false;
    this.index.delete(key);
    this.order.delete(entry);
    return true;
  }

  clear(): void {
    this.index.clear();
    this.order.clear();
  }

  /** Sets `key` at the slot of the registering setup and unregisters it when that scope disposes. */
  set(key: K, value: V): void {
    const existing = this.index.get(key);
    const entry: MapEntry<K, V> = { key, value: shallowRef(value) };
    this.order.add(entry);
    this.index.set(key, entry);
    if (existing !== undefined) {
      this.order.delete(existing);
    }
    onScopeDispose(() => {
      if (this.index.get(key) === entry) this.delete(key);
    });
  }
}

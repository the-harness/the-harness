import type { FieldKey } from "@harness/variants";
import {
  computed,
  effectScope,
  getCurrentScope,
  onScopeDispose,
  shallowReactive,
  type ComputedRef,
  type EffectScope,
  type Ref,
} from "reactivity";
import { type Config, DEFAULT_STAGE_ORDER, type ConfigStage } from "../configuration.ts";

interface LayerEntry {
  readonly layer: ReadonlyMap<string, unknown>;
  readonly stage: ConfigStage;
}

function mergeValues(left: unknown, right: unknown): unknown {
  if (right === undefined) return left;
  if (
    !left ||
    !right ||
    typeof left !== "object" ||
    typeof right !== "object" ||
    Array.isArray(left) ||
    Array.isArray(right)
  ) {
    return right;
  }
  const merged = { ...left } as Record<string, unknown>;
  for (const [key, value] of Object.entries(right)) {
    merged[key] = mergeValues(merged[key], value);
  }
  return merged;
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((item, index) => deepEqual(item, right[index]));
  }
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (!Object.hasOwn(right, key)) return false;
    if (
      !deepEqual(
        (left as Record<string, unknown>)[key],
        (right as Record<string, unknown>)[key],
      )
    ) {
      return false;
    }
  }
  return true;
}

export class UiConfigService {
  private readonly stageOrder: readonly ConfigStage[];
  private readonly entries = shallowReactive<LayerEntry[]>([]);
  private readonly fallbackUser = shallowReactive(new Map<string, unknown>());
  private readonly cacheScope: EffectScope = effectScope(true);
  private readonly orderedLayers: ComputedRef<readonly ReadonlyMap<string, unknown>[]>;
  private readonly fieldCache = new WeakMap<FieldKey<Config, any>, ComputedRef<unknown>>();

  constructor(stageOrder?: readonly ConfigStage[]) {
    this.stageOrder = stageOrder ?? DEFAULT_STAGE_ORDER;
    onScopeDispose(() => {
      this.cacheScope.stop();
    });
    this.orderedLayers = this.cacheScope.run(() =>
      computed(() => {
        const rank = new Map(this.stageOrder.map((stage, index) => [stage, index]));
        const hasUserLayer = this.entries.some(
          (entry) => entry.stage === "user" && entry.layer instanceof Map,
        );
        const all: LayerEntry[] = hasUserLayer
          ? [...this.entries]
          : [{ stage: "user", layer: this.fallbackUser }, ...this.entries];

        if (!this.stageOrder.length) return all.map((entry) => entry.layer);
        return all
          .map((entry, index) => ({
            entry,
            index,
            order: rank.get(entry.stage) ?? this.stageOrder.length,
          }))
          .sort((a, b) => a.order - b.order || a.index - b.index)
          .map((item) => item.entry.layer);
      }),
    )!;
  }

  private writableUserMap(): Map<string, unknown> {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const entry = this.entries[i]!;
      if (entry.stage === "user" && entry.layer instanceof Map) return entry.layer;
    }
    return this.fallbackUser;
  }

  useLayer(stage: ConfigStage, layer: ReadonlyMap<string, unknown>): void {
    if (!getCurrentScope()?.active) {
      throw new Error("useLayer() requires an active EffectScope");
    }
    const entry: LayerEntry = { layer, stage };
    onScopeDispose(() => {
      const index = this.entries.indexOf(entry);
      if (index !== -1) this.entries.splice(index, 1);
    });
    this.entries.push(entry);
  }

  private read<TValue>(key: FieldKey<Config, TValue>): TValue | undefined {
    let cached = this.fieldCache.get(key);
    if (!cached) {
      let hasPrevious = false;
      let previous: unknown;
      cached = this.cacheScope.run(() =>
        computed(() => {
          let result: unknown;
          for (const layer of this.orderedLayers.value) {
            const raw = layer.get(key.name);
            if (raw === undefined) continue;
            const parsed = key.schema.safeParse(raw);
            if (parsed.success && parsed.data !== undefined) {
              result = mergeValues(result, parsed.data);
            }
          }
          if (hasPrevious && deepEqual(previous, result)) {
            return previous;
          }
          hasPrevious = true;
          previous = result;
          return result;
        }),
      )!;
      this.fieldCache.set(key, cached);
    }
    return cached.value as TValue | undefined;
  }

  use<TValue>(key: FieldKey<Config, TValue>): Ref<TValue> {
    if (!getCurrentScope()?.active) {
      throw new Error("UiConfigService.use() requires an active EffectScope");
    }
    return computed<TValue>({
      get: () => {
        const value = this.read(key);
        if (value !== undefined) return value;
        const parsed = key.schema.safeParse(undefined);
        return (parsed.success ? parsed.data : undefined) as TValue;
      },
      set: (next) => {
        const target = this.writableUserMap();
        if (next === undefined) target.delete(key.name);
        else target.set(key.name, key.schema.parse(next));
      },
    });
  }
}

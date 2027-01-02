import { reactive as coreReactive } from "reactivity";
import { reactive as vueReactive } from "vue";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import {
  beginModuleEvaluation,
  endModuleEvaluation,
  takeModuleUpdateEffects,
} from "../../packages/hot/src/index.ts";
import {
  DuplicateFieldError,
  DuplicateVariantError,
  ExtensibleFields,
  ExtensibleVariants,
  deserializeValue,
  serializeValue,
  variant,
  type SerializedVariant,
  type VariantConstructor,
} from "../../packages/variants/src/index.ts";

function register(name: string, ctor: VariantConstructor): void {
  variant(name)(ctor);
}

class Meta extends ExtensibleFields {}
const labelField = Meta.defineField("tests:variants:label", z.string());
const countField = Meta.defineField("tests:variants:count", z.number());

class Root extends ExtensibleVariants.withFields({
  name: z.string(),
  meta: Meta.schema().default(() => new Meta()),
}) {}
class Child extends Root.withFields({
  childOnly: z.boolean(),
}) {}
class Leaf extends Child.withFields({
  leafOnly: z.string(),
}) {}
class Unregistered extends ExtensibleVariants {}

describe("extensible fields", () => {
  it("scopes, isolates and validates field keys", () => {
    expect(() => Meta.defineField("unscoped", z.number())).toThrow(
      'Field name "unscoped" must be scoped as "<author>:<package>:<name>"',
    );
    expect(() => Meta.defineField("tests:variants:label", z.number())).toThrow(DuplicateFieldError);

    class OtherMeta extends ExtensibleFields {}
    const otherLabel = OtherMeta.defineField("tests:variants:label", z.string());
    const meta = new Meta({ [labelField.name]: "value", skipped: undefined });
    meta.set(countField, 2);

    expect(meta.get(labelField)).toBe("value");
    expect(meta.get(countField)).toBe(2);
    expect(meta.has(labelField)).toBe(true);
    expect(meta.delete(countField)).toBe(true);
    expect(meta.delete(countField)).toBe(false);
    expect(meta.get(countField)).toBeUndefined();
    expect(new OtherMeta().get(otherLabel)).toBeUndefined();
    expect(() => Meta.defineField("tests:variants:label", z.number())).toThrow(
      'Duplicate field name: "tests:variants:label"',
    );
  });

  it("copies, serializes and deserializes only defined values", () => {
    const meta = new Meta();
    meta.set(labelField, "a");
    meta.set(countField, 0);
    const copy = new Meta(meta);

    expect(copy.get(labelField)).toBe("a");
    expect(copy.get(countField)).toBe(0);
    expect(ExtensibleFields.serialize(copy)).toEqual({
      "tests:variants:label": "a",
      "tests:variants:count": 0,
    });
    expect(
      ExtensibleFields.serialize(copy, (value) =>
        typeof value === "string" ? value.toUpperCase() : value,
      ),
    ).toEqual({ "tests:variants:label": "A", "tests:variants:count": 0 });

    const restored = Meta.deserialize({
      "tests:variants:label": "A",
      "tests:variants:count": 3,
    });
    expect(restored).toBeInstanceOf(Meta);
    expect(restored.get(labelField)).toBe("A");
    expect(restored.get(countField)).toBe(3);
    expect(Meta.deserialize(undefined)).toEqual(new Meta());
  });
});

describe("extensible variants", () => {
  it("registers variant names and rejects invalid or duplicate names", () => {
    expect(() => variant("invalid")).toThrow(
      'Variant name "invalid" must be scoped as "<author>:<package>:<name>"',
    );

    class First extends ExtensibleVariants {}
    class Second extends ExtensibleVariants {}
    register("tests:variants:duplicate", First);
    expect(() => register("tests:variants:duplicate", First)).not.toThrow();
    expect(() => register("tests:variants:duplicate", Second)).toThrow(DuplicateVariantError);
    expect(() => register("tests:variants:duplicate", Second)).toThrow(
      'Duplicate variant name: "tests:variants:duplicate"',
    );
  });

  it("creates instances by chain and round-trips nested fields and variants", () => {
    register("tests:variants:root", Root);
    register("tests:variants:child", Child);
    register("tests:variants:leaf", Leaf);

    const meta = new Meta();
    meta.set(labelField, "hello");
    meta.set(countField, 2);
    const leaf = Leaf.create({
      name: "leaf",
      childOnly: true,
      leafOnly: "leaf",
      meta,
    });

    expect(leaf).toBeInstanceOf(Leaf);
    expect(leaf.meta).toBe(meta);
    expect(ExtensibleVariants.getVariantChain(leaf)).toEqual([
      "tests:variants:root",
      "tests:variants:child",
      "tests:variants:leaf",
    ]);

    const serialized = ExtensibleVariants.serialize(leaf);
    expect(serialized).toEqual({
      $variants: ["tests:variants:root", "tests:variants:child", "tests:variants:leaf"],
      name: "leaf",
      childOnly: true,
      leafOnly: "leaf",
      meta: {
        "tests:variants:label": "hello",
        "tests:variants:count": 2,
      },
    });

    const restored = ExtensibleVariants.deserialize(serialized) as Leaf;
    expect(restored).toBeInstanceOf(Leaf);
    expect(restored.meta).toBeInstanceOf(Meta);
    expect(restored.meta?.get(labelField)).toBe("hello");
    expect(restored.meta?.get(countField)).toBe(2);
    expect(ExtensibleVariants.serialize(restored)).toEqual(serialized);
  });

  it("falls back to a known base variant and rejects unknown chains or wrong bases", () => {
    register("tests:variants:root", Root);
    const withUnknownLeaf: SerializedVariant = {
      $variants: ["tests:variants:root", "tests:variants:removed"],
      name: "fallback",
    };
    const fallback = ExtensibleVariants.deserialize(withUnknownLeaf) as Root;
    expect(fallback).toBeInstanceOf(Root);
    expect(fallback.name).toBe("fallback");

    expect(() =>
      ExtensibleVariants.deserialize({ $variants: ["tests:variants:removed"], name: "x" }),
    ).toThrow("Unknown variant chain: tests:variants:removed");
    expect(() => Child.deserialize({ $variants: ["tests:variants:root"], name: "x" })).toThrow(
      TypeError,
    );
  });

  it("rejects serializing variants that were never registered", () => {
    const value = Unregistered.create();
    expect(() => ExtensibleVariants.serialize(value)).toThrow(
      'Variant class "Unregistered" is not registered with @variant()',
    );
  });

  it("synthesizes placeholder subclasses for unknown tails and round-trips through Vue reactive proxies", () => {
    class PathBase extends ExtensibleVariants.withFields({
      name: z.string(),
    }) {
      getName(): string {
        return this.name;
      }
    }
    register("tests:variants:path-base", PathBase);

    const known = PathBase.create({ name: "known" });
    expect(ExtensibleVariants.isFallback(known)).toBe(false);

    const raw: SerializedVariant = {
      $variants: [
        "tests:variants:path-base",
        "tests:variants:plugin-mid",
        "tests:variants:plugin-leaf",
      ],
      name: "remote",
      pluginPayload: { id: 7, tags: ["a", "b"] },
    };
    const fallback = ExtensibleVariants.deserialize(raw) as PathBase;
    const secondFallback = ExtensibleVariants.deserialize(raw) as PathBase;

    expect(fallback).toBeInstanceOf(PathBase);
    expect(fallback.constructor).not.toBe(PathBase);
    expect(fallback.constructor).toBe(secondFallback.constructor);
    expect(fallback.getName()).toBe("remote");
    expect(ExtensibleVariants.isFallback(fallback)).toBe(true);
    expect(ExtensibleVariants.getVariantChain(fallback)).toEqual([
      "tests:variants:path-base",
      "tests:variants:plugin-mid",
      "tests:variants:plugin-leaf",
    ]);
    expect(ExtensibleVariants.serialize(fallback)).toEqual(raw);
    expect(serializeValue(fallback)).toEqual(raw);

    // Must work identically when wrapped in Vue reactive() or @reactive-vscode/reactivity reactive() Proxy.
    const vueState = vueReactive({ path: fallback });
    expect(ExtensibleVariants.isFallback(vueState.path)).toBe(true);
    expect(ExtensibleVariants.getVariantChain(vueState.path)).toEqual(raw.$variants);
    expect(ExtensibleVariants.serialize(vueState.path)).toEqual(raw);
    expect(serializeValue(vueState)).toEqual({ path: raw });

    const coreState = coreReactive({ path: fallback });
    expect(ExtensibleVariants.isFallback(coreState.path)).toBe(true);
    expect(ExtensibleVariants.getVariantChain(coreState.path)).toEqual(raw.$variants);
    expect(ExtensibleVariants.serialize(coreState.path)).toEqual(raw);
    expect(serializeValue(coreState)).toEqual({ path: raw });
  });

  it("upgrades existing fallback instances on late registration", () => {
    class LateBase extends ExtensibleVariants.withFields({
      name: z.string(),
    }) {}
    register("tests:variants:late-base", LateBase);

    const raw: SerializedVariant = {
      $variants: ["tests:variants:late-base", "tests:variants:late-sub"],
      name: "alpha",
      tag: "beta",
    };
    const instance = ExtensibleVariants.deserialize(raw) as LateBase & {
      readonly tag: string;
      describe?: () => string;
    };
    const reactiveState = vueReactive({ item: instance });

    expect(instance).toBeInstanceOf(LateBase);
    expect(instance.constructor).not.toBe(LateBase);
    expect(ExtensibleVariants.isFallback(instance)).toBe(true);
    expect(ExtensibleVariants.isFallback(reactiveState.item)).toBe(true);
    expect(ExtensibleVariants.getVariantChain(instance)).toEqual([
      "tests:variants:late-base",
      "tests:variants:late-sub",
    ]);

    class LateSub extends LateBase.withFields({
      tag: z.string(),
    }) {
      describe(): string {
        return `${this.name}:${this.tag}`;
      }
    }
    register("tests:variants:late-sub", LateSub);

    expect(instance).toBeInstanceOf(LateSub);
    expect(instance).toBeInstanceOf(LateBase);
    expect(instance.describe?.()).toBe("alpha:beta");
    expect(ExtensibleVariants.isFallback(instance)).toBe(false);
    expect(ExtensibleVariants.getVariantChain(instance)).toEqual([
      "tests:variants:late-base",
      "tests:variants:late-sub",
    ]);
    expect(ExtensibleVariants.serialize(instance)).toEqual(raw);

    expect(reactiveState.item).toBeInstanceOf(LateSub);
    expect(reactiveState.item.describe?.()).toBe("alpha:beta");
    expect(ExtensibleVariants.isFallback(reactiveState.item)).toBe(false);
    expect(ExtensibleVariants.getVariantChain(reactiveState.item)).toEqual(raw.$variants);
    expect(ExtensibleVariants.serialize(reactiveState.item)).toEqual(raw);
  });

  it("upgrades multi-hop placeholder chains across partial registration, HMR, removal, and rollback", () => {
    class ChainBase extends ExtensibleVariants.withFields({
      id: z.string(),
    }) {}
    register("tests:variants:chain-base", ChainBase);

    const raw: SerializedVariant = {
      $variants: [
        "tests:variants:chain-base",
        "tests:variants:chain-mid",
        "tests:variants:chain-leaf",
      ],
      id: "n1",
      midProp: "m",
      leafProp: "l",
    };
    const inst = ExtensibleVariants.deserialize(raw) as ChainBase & {
      midLabel?: () => string;
      leafLabel?: () => string;
    };

    expect(inst).toBeInstanceOf(ChainBase);
    expect(ExtensibleVariants.isFallback(inst)).toBe(true);
    expect(ExtensibleVariants.getVariantChain(inst)).toEqual(raw.$variants);

    // Partial late registration: register Mid first via module evaluation.
    beginModuleEvaluation("/chain-mid.ts");
    class ChainMidV1 extends ChainBase.withFields({
      midProp: z.string(),
    }) {
      midLabel(): string {
        return `mid-v1:${this.midProp}`;
      }
    }
    register("tests:variants:chain-mid", ChainMidV1);
    endModuleEvaluation("/chain-mid.ts");

    expect(inst).toBeInstanceOf(ChainMidV1);
    expect(inst.midLabel?.()).toBe("mid-v1:m");
    expect(ExtensibleVariants.isFallback(inst)).toBe(true);
    expect(ExtensibleVariants.getVariantChain(inst)).toEqual(raw.$variants);

    // A second deserialization while Leaf is still unknown attaches to ChainMidV1.
    const inst2 = ExtensibleVariants.deserialize(raw) as ChainBase & {
      midLabel?: () => string;
      leafLabel?: () => string;
    };
    expect(inst2).toBeInstanceOf(ChainMidV1);
    expect(ExtensibleVariants.isFallback(inst2)).toBe(true);

    // Staged Leaf V1 registration does not apply until committed, and rolls back cleanly.
    beginModuleEvaluation("/chain-leaf.ts", true);
    class ChainLeafV1 extends ChainMidV1.withFields({
      leafProp: z.string(),
    }) {
      leafLabel(): string {
        return `leaf-v1:${this.id}:${this.leafProp}`;
      }
    }
    register("tests:variants:chain-leaf", ChainLeafV1);
    endModuleEvaluation("/chain-leaf.ts");

    expect(inst).not.toBeInstanceOf(ChainLeafV1);
    expect(inst.leafLabel).toBeUndefined();
    expect(ExtensibleVariants.isFallback(inst)).toBe(true);

    const commitV1Rollbacks = takeModuleUpdateEffects("/chain-leaf.ts").map((effect) => effect());
    expect(inst).toBeInstanceOf(ChainLeafV1);
    expect(inst2).toBeInstanceOf(ChainLeafV1);
    expect(inst.leafLabel?.()).toBe("leaf-v1:n1:l");
    expect(inst2.leafLabel?.()).toBe("leaf-v1:n1:l");
    expect(ExtensibleVariants.isFallback(inst)).toBe(false);
    expect(ExtensibleVariants.getVariantChain(inst)).toEqual(raw.$variants);
    expect(ExtensibleVariants.serialize(inst)).toEqual(raw);

    // Roll back V1 commit: both instances revert to fallback placeholders.
    for (const rollback of commitV1Rollbacks.reverse()) rollback();
    expect(inst).not.toBeInstanceOf(ChainLeafV1);
    expect(inst).toBeInstanceOf(ChainMidV1);
    expect(inst.leafLabel).toBeUndefined();
    expect(ExtensibleVariants.isFallback(inst)).toBe(true);
    expect(ExtensibleVariants.getVariantChain(inst)).toEqual(raw.$variants);

    // Commit V1, then HMR upgrade to V2 (and verify V2 rollback and re-commit).
    beginModuleEvaluation("/chain-leaf.ts", true);
    register("tests:variants:chain-leaf", ChainLeafV1);
    endModuleEvaluation("/chain-leaf.ts");
    takeModuleUpdateEffects("/chain-leaf.ts").forEach((effect) => effect());

    beginModuleEvaluation("/chain-leaf.ts", true);
    class ChainLeafV2 extends ChainMidV1.withFields({
      leafProp: z.string(),
    }) {
      leafLabel(): string {
        return `leaf-v2:${this.id}:${this.leafProp}`;
      }
    }
    register("tests:variants:chain-leaf", ChainLeafV2);
    endModuleEvaluation("/chain-leaf.ts");
    const commitV2Rollbacks = takeModuleUpdateEffects("/chain-leaf.ts").map((effect) => effect());

    expect(inst).toBeInstanceOf(ChainLeafV2);
    expect(inst).toBeInstanceOf(ChainLeafV1);
    expect(inst.leafLabel?.()).toBe("leaf-v2:n1:l");
    expect(inst2.leafLabel?.()).toBe("leaf-v2:n1:l");
    expect(ExtensibleVariants.isFallback(inst)).toBe(false);
    expect(ExtensibleVariants.getVariantChain(inst)).toEqual(raw.$variants);

    // Rolling back V2 restores V1 methods on existing instances.
    for (const rollback of commitV2Rollbacks.reverse()) rollback();
    expect(inst.leafLabel?.()).toBe("leaf-v1:n1:l");
    expect(ExtensibleVariants.isFallback(inst)).toBe(false);

    // Module update removing Leaf reverts placeholder to fallback, and rollback restores V1.
    beginModuleEvaluation("/chain-leaf.ts", true);
    endModuleEvaluation("/chain-leaf.ts");
    const removeRollbacks = takeModuleUpdateEffects("/chain-leaf.ts").map((effect) => effect());

    expect(inst).not.toBeInstanceOf(ChainLeafV1);
    expect(inst).toBeInstanceOf(ChainMidV1);
    expect(inst.leafLabel).toBeUndefined();
    expect(ExtensibleVariants.isFallback(inst)).toBe(true);
    expect(ExtensibleVariants.getVariantChain(inst)).toEqual(raw.$variants);
    expect(ExtensibleVariants.serialize(inst)).toEqual(raw);

    for (const rollback of removeRollbacks.reverse()) rollback();
    expect(inst).toBeInstanceOf(ChainLeafV1);
    expect(inst.leafLabel?.()).toBe("leaf-v1:n1:l");
    expect(ExtensibleVariants.isFallback(inst)).toBe(false);
  });

  it("defines own properties safely without prototype pollution and rejects unknown versioned variants", () => {
    class SafeBase extends ExtensibleVariants.withFields({
      name: z.string(),
    }) {
      get label(): string {
        return `label:${this.name}`;
      }
    }
    register("tests:variants:safe-base", SafeBase);

    const protoPayload = JSON.parse(
      '{"$variants":["tests:variants:safe-base","tests:variants:safe-unknown"],"name":"ok","__proto__":{"polluted":true},"extra":"kept"}',
    );
    const restored = deserializeValue(protoPayload) as SafeBase & { readonly extra: string };

    expect(restored).toBeInstanceOf(SafeBase);
    expect(Object.getPrototypeOf(restored)).not.toEqual({ polluted: true });
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
    expect(Object.hasOwn(restored, "__proto__")).toBe(true);
    expect(Object.getOwnPropertyDescriptor(restored, "__proto__")?.value).toEqual({
      polluted: true,
    });
    expect(restored.name).toBe("ok");
    expect(restored.label).toBe("label:ok");
    expect(restored.extra).toBe("kept");
    expect(ExtensibleVariants.isFallback(restored)).toBe(true);
    expect(ExtensibleVariants.getVariantChain(restored)).toEqual([
      "tests:variants:safe-base",
      "tests:variants:safe-unknown",
    ]);

    const reserialized = ExtensibleVariants.serialize(restored);
    expect(Object.getPrototypeOf(reserialized)).toBe(Object.prototype);
    expect(Object.getOwnPropertyDescriptor(reserialized, "__proto__")?.value).toEqual({
      polluted: true,
    });
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();

    // Own "constructor" payload does not break getVariantChain() or instanceof.
    const ctorPayload = JSON.parse(
      '{"$variants":["tests:variants:safe-base","tests:variants:safe-unknown"],"name":"ok","constructor":"custom-value"}',
    );
    const withCtorField = deserializeValue(ctorPayload) as SafeBase;
    expect(withCtorField).toBeInstanceOf(SafeBase);
    expect(ExtensibleVariants.getVariantChain(withCtorField)).toEqual([
      "tests:variants:safe-base",
      "tests:variants:safe-unknown",
    ]);
    expect(ExtensibleVariants.isFallback(withCtorField)).toBe(true);

    expect(() =>
      ExtensibleVariants.deserialize({
        $variants: ["tests:variants:safe-base", "tests:variants:future@2"],
        name: "v2",
      }),
    ).toThrow('Unsupported variant version "tests:variants:future@2"');
  });

  it("supports function fields, excludes getters from props, and allows subclasses to default base fields", () => {
    class ActionBase extends ExtensibleVariants.withFields({
      name: z.string(),
      run: z.custom<(x: number) => number>((v) => typeof v === "function"),
    }) {
      get summary(): string {
        return `action:${this.name}`;
      }
    }
    class DefaultAction extends ActionBase.withFields({
      name: z.string().default("default-name"),
    }) {}

    const base = ActionBase.create({ name: "inc", run: (x) => x + 1 });
    expect(base.run(2)).toBe(3);
    expect(base.summary).toBe("action:inc");
    expect(Object.hasOwn(base, "summary")).toBe(false);

    const defaulted = DefaultAction.create({ run: (x) => x * 2 });
    expect(defaulted.name).toBe("default-name");
    expect(defaulted.run(3)).toBe(6);
    expect(defaulted.summary).toBe("action:default-name");
  });
});

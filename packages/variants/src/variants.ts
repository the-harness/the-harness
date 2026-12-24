/// <reference types="vite-plus/client" />
import {
  applyWithModuleUpdate,
  canonicalClass,
  currentModuleEvaluation,
  isLiveModuleEvaluation,
  latestClass,
  registerClassVersion,
  registerModuleUpdateEffect,
  relateClassVersions,
  type ModuleEvaluation,
} from "@harness/hot";
import { shallowReactive } from "reactivity";
import { z } from "zod";
import { ExtensibleFields, type FieldConstructor } from "./fields.ts";

declare const fieldInputBrand: unique symbol;

export type VariantProps<TInstance> = TInstance extends {
  readonly [fieldInputBrand]?: infer TFieldInput;
}
  ? TFieldInput
  : {
      readonly [
        K in keyof TInstance as TInstance[K] extends (...args: any[]) => any ? never : K
      ]: TInstance[K];
    };

export type VariantConstructor<T extends ExtensibleVariants = ExtensibleVariants> =
  abstract new (...args: any[]) => T;

export interface SerializedVariant {
  readonly $variants: readonly string[];
  readonly [key: string]: unknown;
}

type ConcreteVariantConstructor = new (props?: Record<string, unknown>) => ExtensibleVariants;

interface VariantRegistry {
  // The @harness/hot instance relating the registered classes; a full reload replaces it.
  readonly hot: typeof canonicalClass;
  readonly nameToCtor: Map<string, ConcreteVariantConstructor>;
  readonly ctorToName: WeakMap<Function, string>;
  readonly nameToModule: Map<string, string | undefined>;
  // The latest evaluation that registered each name and its class, applied or not.
  readonly nameToClaim: Map<string, VariantClaim>;
  readonly placeholdersByParent: WeakMap<Function, Map<string, ConcreteVariantConstructor>>;
  readonly nameToPlaceholders: Map<string, Set<ConcreteVariantConstructor>>;
  base: Function | undefined;
}

interface VariantClaim {
  readonly evaluation: ModuleEvaluation;
  readonly ctor: ConcreteVariantConstructor;
}

interface PlaceholderChange {
  readonly placeholder: ConcreteVariantConstructor;
  readonly prevProto: object | null;
  readonly prevName: string | undefined;
}

const REGISTRY_KEY = "harness:variants";
// Re-evaluating this module keeps the registered classes and relates the new base class to the
// previous one, so values created before still serialize and pass instanceof checks.
const carried = import.meta.hot?.data[REGISTRY_KEY] as VariantRegistry | undefined;
const registry: VariantRegistry =
  carried?.hot === canonicalClass
    ? carried
    : {
        hot: canonicalClass,
        nameToCtor: shallowReactive(new Map()),
        ctorToName: new WeakMap(),
        nameToModule: new Map(),
        nameToClaim: new Map(),
        placeholdersByParent: new WeakMap(),
        nameToPlaceholders: new Map(),
        base: undefined,
      };
if (import.meta.hot) import.meta.hot.data[REGISTRY_KEY] = registry;
const {
  nameToCtor,
  ctorToName,
  nameToModule,
  nameToClaim,
  placeholdersByParent,
  nameToPlaceholders,
} = registry;

function isPrototypeCycle(proto: object, nextProto: object): boolean {
  return proto === nextProto || Object.prototype.isPrototypeOf.call(proto, nextProto);
}

function getOrCreatePlaceholder(
  parent: ConcreteVariantConstructor,
  name: string,
): ConcreteVariantConstructor {
  let byName = placeholdersByParent.get(parent);
  if (byName === undefined) {
    byName = new Map();
    placeholdersByParent.set(parent, byName);
  }
  const existing = byName.get(name);
  if (existing !== undefined) return existing;
  const placeholder = class extends parent {};
  byName.set(name, placeholder);
  let set = nameToPlaceholders.get(name);
  if (set === undefined) {
    set = new Set();
    nameToPlaceholders.set(name, set);
  }
  set.add(placeholder);
  ctorToName.set(placeholder, name);
  return placeholder;
}

function upgradePlaceholders(name: string, targetProto: object): PlaceholderChange[] {
  const placeholders = nameToPlaceholders.get(name);
  if (placeholders === undefined) return [];
  const changes: PlaceholderChange[] = [];
  for (const placeholder of placeholders) {
    const proto = placeholder.prototype as object;
    const prevProto = Object.getPrototypeOf(proto) as object | null;
    const prevName = ctorToName.get(placeholder);
    if (prevProto === targetProto && prevName === undefined) continue;
    if (isPrototypeCycle(proto, targetProto)) continue;
    changes.push({ placeholder, prevProto, prevName });
    if (prevProto !== targetProto) {
      Object.setPrototypeOf(proto, targetProto);
    }
    // Real target carries `name` on the prototype chain now; delete here to avoid duplicating it.
    ctorToName.delete(placeholder);
  }
  return changes;
}

function revertPlaceholdersToBase(name: string): PlaceholderChange[] {
  const placeholders = nameToPlaceholders.get(name);
  if (placeholders === undefined) return [];
  const changes: PlaceholderChange[] = [];
  for (const placeholder of placeholders) {
    const parent = Object.getPrototypeOf(placeholder) as Function | null;
    const baseProto = (parent?.prototype ?? null) as object | null;
    const proto = placeholder.prototype as object;
    const prevProto = Object.getPrototypeOf(proto) as object | null;
    const prevName = ctorToName.get(placeholder);
    if (prevProto === baseProto && prevName === name) continue;
    if (baseProto !== null && isPrototypeCycle(proto, baseProto)) continue;
    changes.push({ placeholder, prevProto, prevName });
    if (prevProto !== baseProto) {
      Object.setPrototypeOf(proto, baseProto);
    }
    ctorToName.set(placeholder, name);
  }
  return changes;
}

function restorePlaceholders(changes: readonly PlaceholderChange[]): void {
  for (let i = changes.length - 1; i >= 0; i--) {
    const { placeholder, prevProto, prevName } = changes[i]!;
    const proto = placeholder.prototype as object;
    if (
      Object.getPrototypeOf(proto) !== prevProto &&
      (prevProto === null || !isPrototypeCycle(proto, prevProto))
    ) {
      Object.setPrototypeOf(proto, prevProto);
    }
    if (prevName === undefined) ctorToName.delete(placeholder);
    else ctorToName.set(placeholder, prevName);
  }
}

// An applied update releases the names its module registered before but no longer registers.
// Values created before keep serializing under the name; serialized data falls back along its
// chain until another class claims the name.
registerModuleUpdateEffect(REGISTRY_KEY, (evaluation) => {
  const released = [...nameToModule]
    .filter(
      ([name, module]) =>
        module === evaluation.module && nameToClaim.get(name)?.evaluation !== evaluation,
    )
    .map(([name]) => [name, nameToCtor.get(name)!] as const);
  const reverted: PlaceholderChange[] = [];
  for (const [name] of released) {
    reverted.push(...revertPlaceholdersToBase(name));
    nameToModule.delete(name);
    nameToCtor.delete(name);
  }
  return () => {
    restorePlaceholders(reverted);
    for (const [name, ctor] of released) {
      nameToModule.set(name, evaluation.module);
      nameToCtor.set(name, ctor);
    }
  };
});

export class DuplicateVariantError extends Error {
  readonly variantName: string;

  constructor(variantName: string) {
    super(`Duplicate variant name: "${variantName}"`);
    this.name = "DuplicateVariantError";
    this.variantName = variantName;
  }
}

const SCOPED_NAME_PATTERN = /^[^:@]+(?::[^:@]+){2,}$/;
const VERSIONED_VARIANT_PATTERN = /@\d+$/;

function defineOwnProp(target: object, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

export function variant<Ctor extends VariantConstructor>(name: string): (target: Ctor) => void {
  if (!SCOPED_NAME_PATTERN.test(name)) {
    throw new Error(
      `Variant name "${name}" must be scoped as "<author>:<package>:<name>" and cannot contain "@"`,
    );
  }
  return (target) => {
    const existing = nameToCtor.get(name);
    const evaluation = currentModuleEvaluation();
    const module = evaluation?.module;
    const claim = nameToClaim.get(name);
    if (evaluation !== undefined && claim?.evaluation === evaluation) {
      throw new DuplicateVariantError(name);
    }
    // Taken by another module's update that is not applied yet.
    if (
      claim !== undefined &&
      claim.evaluation.module !== module &&
      isLiveModuleEvaluation(claim.evaluation)
    ) {
      throw new DuplicateVariantError(name);
    }
    if (existing !== undefined && existing !== (target as unknown)) {
      // The module that registered the name is being re-evaluated by a hot update.
      if (module === undefined || nameToModule.get(name) !== module) {
        throw new DuplicateVariantError(name);
      }
      relateClassVersions(existing, target);
    }
    const ctor = target as unknown as ConcreteVariantConstructor;
    const claimed = evaluation === undefined ? undefined : { evaluation, ctor };
    if (claimed !== undefined) nameToClaim.set(name, claimed);
    ctorToName.set(target, name);
    applyWithModuleUpdate(() => {
      const prevCtor = nameToCtor.get(name);
      const prevModule = nameToModule.get(name);
      if (prevCtor !== undefined && prevModule !== module) throw new DuplicateVariantError(name);
      if (claimed !== undefined) nameToClaim.set(name, claimed);
      const prevLatest = existing === undefined ? undefined : latestClass(existing);
      if (existing !== undefined) registerClassVersion(existing, target);
      const upgraded = upgradePlaceholders(name, target.prototype as object);
      nameToModule.set(name, module);
      nameToCtor.set(name, ctor);
      return () => {
        restorePlaceholders(upgraded);
        // A rejected update neither shows nor reserves the name until it is retried.
        if (nameToClaim.get(name) === claimed) nameToClaim.delete(name);
        if (prevLatest !== undefined) registerClassVersion(target, prevLatest);
        if (prevCtor === undefined) {
          nameToModule.delete(name);
          nameToCtor.delete(name);
        } else {
          nameToModule.set(name, prevModule);
          nameToCtor.set(name, prevCtor);
        }
      };
    });
  };
}

// Module code also sees the classes staged by the latest evaluation of each module that did not
// throw, e.g. its own or those of modules evaluated before it in the same update; other code only
// sees applied ones.
function registeredClass(name: string): ConcreteVariantConstructor | undefined {
  const applied = nameToCtor.get(name);
  const claim = nameToClaim.get(name);
  if (
    claim !== undefined &&
    claim.ctor !== applied &&
    currentModuleEvaluation() !== undefined &&
    isLiveModuleEvaluation(claim.evaluation)
  ) {
    return claim.ctor;
  }
  return applied === undefined ? undefined : latestClass(applied);
}

function getVariantChain(instance: ExtensibleVariants): string[] {
  const chain: string[] = [];
  const base = canonicalClass(ExtensibleVariants);
  for (
    let proto = Object.getPrototypeOf(instance) as object | null;
    proto !== null && proto !== Object.prototype;
    proto = Object.getPrototypeOf(proto) as object | null
  ) {
    if (!Object.hasOwn(proto, "constructor")) continue;
    const ctor = (proto as { constructor: unknown }).constructor;
    if (typeof ctor !== "function") continue;
    if (canonicalClass(ctor) === base) break;
    const name = ctorToName.get(ctor);
    if (name !== undefined) {
      chain.unshift(name);
    }
  }
  return chain;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

declare const Buffer:
  | {
      from(arrayBuffer: ArrayBufferLike, byteOffset?: number, length?: number): Uint8Array & { toString(encoding: string): string };
      from(data: string, encoding: string): Uint8Array;
    }
  | undefined;

function encodeBytes(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  }
  const CHUNK = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

function decodeBytes(base64: string): Uint8Array {
  if (typeof Buffer !== "undefined") {
    const buf = Buffer.from(base64, "base64");
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function serializeValue(value: unknown): unknown {
  if (value instanceof Uint8Array) {
    return { $bytes: encodeBytes(value) };
  }
  if (value instanceof ExtensibleVariants) {
    const chain = getVariantChain(value);
    if (chain.length === 0) {
      const protoCtor = (Object.getPrototypeOf(value) as { constructor?: Function } | null)
        ?.constructor;
      throw new Error(
        `Variant class "${protoCtor?.name || "<anonymous>"}" is not registered with @variant()`,
      );
    }
    const out: Record<string, unknown> = { $variants: chain };
    for (const [k, v] of Object.entries(value)) {
      if (v instanceof ExtensibleFields) {
        const serializedFields = ExtensibleFields.serialize(v, serializeValue);
        if (Object.keys(serializedFields).length > 0) {
          defineOwnProp(out, k, serializedFields);
        }
      } else if (v !== undefined) {
        defineOwnProp(out, k, serializeValue(v));
      }
    }
    return out as SerializedVariant;
  }
  if (value instanceof ExtensibleFields) {
    return ExtensibleFields.serialize(value, serializeValue);
  }
  if (Array.isArray(value)) {
    return value.map(serializeValue);
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        defineOwnProp(out, k, serializeValue(v));
      }
    }
    return out;
  }
  return value;
}

export function deserializeValue(raw: unknown): unknown {
  if (Array.isArray(raw)) {
    return raw.map(deserializeValue);
  }
  if (!isPlainObject(raw)) {
    return raw;
  }
  const bytes = raw["$bytes"];
  if (typeof bytes === "string" && Object.keys(raw).length === 1) {
    return decodeBytes(bytes);
  }
  const variants = raw["$variants"];
  if (
    Array.isArray(variants) &&
    variants.every((item): item is string => typeof item === "string")
  ) {
    for (const name of variants) {
      if (VERSIONED_VARIANT_PATTERN.test(name) && registeredClass(name) === undefined) {
        throw new Error(`Unsupported variant version "${name}". Please upgrade the application.`);
      }
    }
    const props: Record<string, unknown> = Object.create(null);
    for (const [k, v] of Object.entries(raw)) {
      if (k === "$variants") continue;
      props[k] = deserializeValue(v);
    }
    for (let i = variants.length - 1; i >= 0; i--) {
      const knownCtor = registeredClass(variants[i]!);
      if (knownCtor !== undefined) {
        let Ctor = knownCtor;
        for (let j = i + 1; j < variants.length; j++) {
          Ctor = getOrCreatePlaceholder(Ctor, variants[j]!);
        }
        const merged = getMergedFieldSchema(Ctor);
        const validatedProps = merged === undefined ? props : merged.parse(props);
        return applyVariantProps(new Ctor(), validatedProps);
      }
    }
    throw new Error(`Unknown variant chain: ${variants.join(" -> ")}`);
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    defineOwnProp(out, k, deserializeValue(v));
  }
  return out;
}

function applyVariantProps<T extends ExtensibleVariants>(
  instance: T,
  props?: Record<string, unknown>,
): T {
  if (props !== undefined) {
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined) continue;
      const current = Object.hasOwn(instance, key)
        ? (instance as Record<string, unknown>)[key]
        : undefined;
      const resolved =
        current instanceof ExtensibleFields && isPlainObject(value)
          ? (
              current.constructor as FieldConstructor & {
                deserialize(
                  raw: Record<string, unknown>,
                  transformValue: (value: unknown) => unknown,
                ): ExtensibleFields;
              }
            ).deserialize(value, deserializeValue)
          : value;
      defineOwnProp(instance, key, resolved);
    }
  }
  return instance;
}

const fieldSchemas = new WeakMap<Function, z.ZodObject<any>>();
const mergedFieldSchemas = new WeakMap<Function, z.ZodObject<any>>();

function getFieldSchemas(ctor: Function): z.ZodObject<any>[] {
  const base = canonicalClass(ExtensibleVariants);
  const schemas: z.ZodObject<any>[] = [];
  for (let current: Function | null = ctor; current !== null && canonicalClass(current) !== base; ) {
    const schema = fieldSchemas.get(current);
    if (schema !== undefined) {
      schemas.unshift(schema);
    }
    const proto = Object.getPrototypeOf(current);
    current = typeof proto === "function" ? proto : null;
  }
  return schemas;
}

function getMergedFieldSchema(ctor: Function): z.ZodObject<any> | undefined {
  const cached = mergedFieldSchemas.get(ctor);
  if (cached !== undefined) return cached;
  const schemas = getFieldSchemas(ctor);
  if (schemas.length === 0) return undefined;
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const schema of schemas) {
    Object.assign(shape, schema.shape);
  }
  const merged = z.looseObject(shape);
  mergedFieldSchemas.set(ctor, merged);
  return merged;
}

export abstract class ExtensibleVariants {
  constructor(props?: Record<string, unknown>) {
    applyVariantProps(this, props);
  }

  static withFields<
    TBase extends abstract new (...args: any[]) => any,
    TShape extends z.ZodRawShape,
  >(
    this: TBase,
    shape: TShape,
  ): (abstract new (...args: ConstructorParameters<TBase>) => InstanceType<TBase> &
    Readonly<z.output<z.ZodObject<TShape>>> & {
      readonly [fieldInputBrand]?: Readonly<z.input<z.ZodObject<TShape>>>;
    }) &
    TBase {
    const schema = z.object(shape);
    class WithFields extends (this as unknown as ConcreteVariantConstructor) {}
    fieldSchemas.set(WithFields, schema);
    return WithFields as never;
  }

  // A hot update re-defines variant classes; values created from any version of a class, or from
  // a class registered under the same variant name, are instances of every version.
  static [Symbol.hasInstance](this: Function, value: unknown): boolean {
    if (typeof value !== "object" || value === null) return false;
    const target = canonicalClass(this);
    const name = ctorToName.get(this);
    const namePlaceholders = name === undefined ? undefined : nameToPlaceholders.get(name);
    const matchByName =
      name !== undefined && !namePlaceholders?.has(this as ConcreteVariantConstructor);
    for (
      let proto = Object.getPrototypeOf(value);
      proto !== null;
      proto = Object.getPrototypeOf(proto)
    ) {
      if (!Object.hasOwn(proto, "constructor")) continue;
      const ctor = (proto as { constructor: Function }).constructor;
      if (canonicalClass(ctor) === target) return true;
      if (
        matchByName &&
        ctorToName.get(ctor) === name &&
        !namePlaceholders?.has(ctor as ConcreteVariantConstructor)
      ) {
        return true;
      }
    }
    return false;
  }

  static create<T extends ExtensibleVariants>(
    this: new (props?: any) => T,
    ...args: keyof VariantProps<T> extends never
      ? [props?: VariantProps<T>]
      : {} extends VariantProps<T>
        ? [props?: VariantProps<T>]
        : [props: VariantProps<T>]
  ): T {
    const Ctor = latestClass(this);
    const merged = getMergedFieldSchema(Ctor);
    const rawProps = args[0] as Record<string, unknown> | undefined;
    const props = merged === undefined ? rawProps : merged.parse(rawProps ?? {});
    return applyVariantProps(new Ctor(), props);
  }

  static schema<T extends ExtensibleVariants>(this: VariantConstructor<T>): z.ZodType<T> {
    return z.custom<T>((val) => val instanceof this, {
      message: `Expected instance of ${this.name || "ExtensibleVariants"}`,
    });
  }

  static getVariantChain(instance: ExtensibleVariants): readonly string[] {
    return getVariantChain(instance);
  }

  static isFallback(instance: ExtensibleVariants): boolean {
    if (typeof instance !== "object" || instance === null) return false;
    const chain = getVariantChain(instance);
    const leaf = chain.at(-1);
    return leaf !== undefined && registeredClass(leaf) === undefined;
  }

  static serialize(instance: ExtensibleVariants): SerializedVariant {
    return serializeValue(instance) as SerializedVariant;
  }

  static deserialize<T extends ExtensibleVariants = ExtensibleVariants>(
    this: VariantConstructor<T>,
    raw: SerializedVariant,
  ): T {
    const value = deserializeValue(raw);
    if (!(value instanceof this)) {
      throw new TypeError(
        `Deserialized value is not an instance of ${this.name || "expected variant base"}`,
      );
    }
    return value;
  }
}

if (registry.base !== undefined) relateClassVersions(registry.base, ExtensibleVariants);
registry.base = ExtensibleVariants;

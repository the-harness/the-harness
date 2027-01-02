```ts
variant<Ctor extends VariantConstructor>(name: string): (target: Ctor) => void // Register serializable variant class ID ("<author>:<package>:<name>"); HMR re-registration in same module records new version; unapplied registrations from other modules also reserve the name; module update releases unregistered names; unapplied registrations are visible only during execution of instrumented modules (latest non-throwing run per module); upgrades matching placeholder subclasses on commit and restores on rollback

abstract class ExtensibleFields {
  static defineField<TValue, TThis extends abstract new (...args: any[]) => ExtensibleFields>(
    this: TThis,
    name: string,
    schema: z.ZodType<TValue>,
  ): FieldKey<InstanceType<TThis>, TValue>; // Define isolated FieldKey bound to container ("<author>:<package>:<name>") with schema validation on get/set; HMR re-definition in same module returns original Key; new definitions apply/revert with the update; unapplied definitions from other modules also reserve the name; module update releases undefined names
  static [Symbol.hasInstance](value: unknown): boolean; // True if value's prototype chain contains any version of this class (including pre-HMR base classes from this module)
  static serialize(instance: ExtensibleFields): Record<string, unknown>;
  static deserialize<T extends ExtensibleFields>(this: FieldConstructor<T>, raw?: Record<string, unknown>): T;
  static schema<T extends ExtensibleFields>(this: FieldConstructor<T>): z.ZodType<T, T>;
  get<TValue>(key: FieldKey<this, TValue>): TValue | undefined;
  has<TValue>(key: FieldKey<this, TValue>): boolean;
  set<TValue>(key: FieldKey<this, TValue>, value: TValue): this;
  delete<TValue>(key: FieldKey<this, TValue>): boolean;
}

abstract class ExtensibleVariants {
  protected constructor();
  static withFields<TBase extends abstract new (...args: any[]) => any, TShape extends z.ZodRawShape>(this: TBase, shape: TShape): (abstract new (...args: ConstructorParameters<TBase>) => InstanceType<TBase> & Readonly<z.output<z.ZodObject<TShape>>>) & TBase; // Return base class extended with Zod-validated fields and input/output types
  static schema<T extends ExtensibleVariants>(this: VariantConstructor<T>): z.ZodType<T>; // Get Zod schema for validating instances of this variant base class
  static [Symbol.hasInstance](value: unknown): boolean; // True if value's prototype chain contains any version or same-named variant of this class
  static create<T extends ExtensibleVariants>(this: VariantConstructor<T>, props: VariantProps<T>): T; // Create instance of latest class version typed by inheritance chain props
  static getVariantChain(instance: ExtensibleVariants): readonly string[]; // Get variant name chain from base class to concrete or placeholder subclass
  static isFallback(instance: ExtensibleVariants): boolean; // True if instance's leaf variant is not currently registered
  static serialize(instance: ExtensibleVariants): SerializedVariant; // Recursively serialize variant and nested variants with $variants inheritance chain
  static deserialize<T extends ExtensibleVariants>(this: VariantConstructor<T>, raw: SerializedVariant): T; // Deserialize by falling back from most-specific subclass in $variants chain toward known base class, synthesizing placeholder subclasses for unknown tails that upgrade on late registration
}

interface SerializedVariant {
  readonly $variants: readonly string[];
  readonly [key: string]: unknown;
}
```

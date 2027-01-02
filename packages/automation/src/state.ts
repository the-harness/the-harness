import { ExtensibleVariants, type VariantConstructor } from "@harness/variants";

// Extensible: subclass with @variant("<author>:<package>:<name>") for persisted automation state.
export abstract class AutomationState extends ExtensibleVariants {
  abstract readonly label: string;
}

export function resolveAutomationStateBase(
  instance: AutomationState,
): VariantConstructor<AutomationState> {
  let ctor: unknown = instance.constructor;
  while (typeof ctor === "function") {
    const parent: unknown = Object.getPrototypeOf(ctor);
    if (parent === AutomationState) {
      return ctor as VariantConstructor<AutomationState>;
    }
    if (parent === ExtensibleVariants || parent === Object || parent === null) {
      break;
    }
    ctor = parent;
  }
  return AutomationState as unknown as VariantConstructor<AutomationState>;
}

export function serializeAutomationStateData(instance: AutomationState): Record<string, unknown> {
  const raw = ExtensibleVariants.serialize(instance);
  const data: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key !== "$variants" && key !== "label") data[key] = value;
  }
  return data;
}

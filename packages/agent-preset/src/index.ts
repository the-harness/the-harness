import { ExtensibleVariants } from "@harness/variants";
import {
  computed,
  getCurrentScope,
  onScopeDispose,
  shallowReactive,
  shallowReadonly,
  type ComputedRef,
  type ShallowReactive,
} from "reactivity";
import type {
  AgentPresetIcon,
  AgentPresetMode,
  AgentPresetModel,
  ChatPreset,
  AgentPresetId,
} from "./types.ts";

export {
  sessionPresetIdField,
  type AgentPresetIcon,
  type AgentPresetMode,
  type AgentPresetModel,
  type ChatPreset,
  type ChatPresetMode,
  type AgentPresetId,
} from "./types.ts";

export function toChatPreset({
  id,
  name,
  description,
  icon,
  modelManaged,
  defaultModelId,
  modes,
  defaultModeId,
}: AgentPreset): ChatPreset {
  return { id, name, description, icon, modelManaged, defaultModelId, modes, defaultModeId };
}

export abstract class AgentPreset extends ExtensibleVariants {
  declare readonly id: AgentPresetId;
  declare readonly name: string;
  declare readonly description?: string;
  declare readonly icon?: AgentPresetIcon;
  declare readonly modelManaged?: boolean;
  declare readonly models?: readonly AgentPresetModel[];
  declare readonly defaultModelId?: string;
  declare readonly modes?: readonly AgentPresetMode[];
  declare readonly defaultModeId?: string;

  prepare(): void {}
  abstract setup(): void;
}

export class AgentPresetRegistry {
  readonly #presets = shallowReactive(new Map<AgentPresetId, AgentPreset>());
  private readonly owner = getCurrentScope();

  constructor() {
    if (this.owner) onScopeDispose(() => this.#presets.clear());
  }

  get presets(): ShallowReactive<ReadonlyMap<AgentPresetId, AgentPreset>> {
    return shallowReadonly(this.#presets) as ShallowReactive<ReadonlyMap<AgentPresetId, AgentPreset>>;
  }

  readonly defaultId: ComputedRef<AgentPresetId | undefined> = computed(
    () => this.#presets.keys().next().value,
  );

  usePreset(preset: AgentPreset): void {
    if (this.owner?.active === false) {
      throw new Error("AgentPresetRegistry is disposed");
    }
    if (getCurrentScope()?.active !== true) {
      throw new Error("usePreset() requires an active EffectScope");
    }
    const { id } = preset;
    if (this.#presets.has(id)) {
      throw new Error(`agent preset '${id}' is already registered`);
    }
    onScopeDispose(() => {
      if (this.#presets.get(id) === preset) {
        this.#presets.delete(id);
      }
    });
    this.#presets.set(id, preset);
  }
}

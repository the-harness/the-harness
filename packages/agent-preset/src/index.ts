import { OrderedMap } from "@harness/di";
import type { ModelId } from "@harness/model";
import { ExtensibleVariants } from "@harness/variants";
import {
  computed,
  getCurrentScope,
  onScopeDispose,
  type ComputedRef,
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
  declare readonly defaultModelId?: ModelId;
  declare readonly modes?: readonly AgentPresetMode[];
  declare readonly defaultModeId?: string;

  prepare(): void {}
  abstract setup(): void;
}

export class AgentPresetRegistry {
  readonly #presets = new OrderedMap<AgentPresetId, AgentPreset>();
  readonly #ordered = computed(() => [...this.#presets.values()]);
  private readonly owner = getCurrentScope();

  constructor() {
    if (this.owner) onScopeDispose(() => this.#presets.clear());
  }

  get presets(): ReadonlyMap<AgentPresetId, AgentPreset> {
    return this.#presets;
  }

  readonly defaultId: ComputedRef<AgentPresetId | undefined> = computed(
    () => this.#ordered.value[0]?.id,
  );

  usePreset(preset: AgentPreset): void {
    if (this.owner?.active === false) {
      throw new Error("AgentPresetRegistry is disposed");
    }
    if (getCurrentScope()?.active !== true) {
      throw new Error("usePreset() requires an active EffectScope");
    }
    if (this.#presets.has(preset.id)) {
      throw new Error(`agent preset '${preset.id}' is already registered`);
    }
    this.#presets.set(preset.id, preset);
  }
}

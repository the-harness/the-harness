import { OrderedMap } from "@harness/di";
import {
  computed,
  getCurrentScope,
  onScopeDispose,
  type ComputedRef,
} from "reactivity";
import { AgentPreset, type AgentPresetId } from "./types.ts";

export {
  AgentPreset,
  DEFAULT_AGENT_PRESET_ICON,
  sessionPresetField,
  toChatPreset,
  type AgentPresetIcon,
  type AgentPresetId,
  type ChatPreset,
} from "./types.ts";

export class AgentPresetRegistry {
  private readonly _presets = new OrderedMap<AgentPresetId, AgentPreset>();
  private readonly ordered = computed(() => [...this._presets.values()]);
  private readonly owner = getCurrentScope();

  constructor() {
    if (this.owner) onScopeDispose(() => this._presets.clear());
  }

  get presets(): ReadonlyMap<AgentPresetId, AgentPreset> {
    return this._presets;
  }

  readonly defaultId: ComputedRef<AgentPresetId | undefined> = computed(
    () => this.ordered.value[0]?.id,
  );

  usePreset(preset: AgentPreset): void {
    if (this.owner?.active === false) {
      throw new Error("AgentPresetRegistry is disposed");
    }
    if (getCurrentScope()?.active !== true) {
      throw new Error("usePreset() requires an active EffectScope");
    }
    if (this._presets.has(preset.id)) {
      throw new Error(`agent preset '${preset.id}' is already registered`);
    }
    this._presets.set(preset.id, preset);
  }
}

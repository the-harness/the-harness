```ts
type AgentPresetId = Branded<"AgentPresetId">;

interface AgentPresetIcon {
  readonly src: string; // image URL or data URL
  readonly monochrome?: boolean; // when true, uses alpha as a mask with the current text color
}

abstract class AgentPreset extends ExtensibleVariants {
  readonly id: AgentPresetId;
  readonly name: string;
  readonly description?: string;
  readonly icon?: AgentPresetIcon;
  readonly modelManaged?: boolean; // when true, the preset manages its own models instead of relying on harness model selection
  readonly models?: readonly AgentPresetModel[]; // models provided by the preset (e.g. returned by an ACP server)
  readonly defaultModelId?: ModelId;
  readonly modes?: readonly AgentPresetMode[]; // run modes provided by the preset
  readonly defaultModeId?: string;
  prepare(): void; // prepares lightweight capabilities (e.g. slash commands) in the current session EffectScope; disposed and rebuilt on preset switch
  abstract setup(): void; // sets up the preset in the current agent EffectScope
}

class AgentPresetRegistry {
  readonly presets: ShallowReactive<ReadonlyMap<AgentPresetId, AgentPreset>>;
  readonly defaultId: ComputedRef<AgentPresetId | undefined>; // earliest currently registered preset ID
  usePreset(preset: AgentPreset): void; // registers in the current EffectScope and unregisters on dispose
}

// ./setups
function useAgentPresetStateSyncHandlers(): void; // registers global AgentPresetStateSyncContract
function useAgentPresetSessionSetupHook(): void; // registers session-level AgentPresetStateSyncContract and AgentPresetRpcContract hooks
function useAgentPresetPrepareHook(): void; // calls prepare() of each session's resolved preset, drafts included
function useAgentPresetSetup(): void; // in a non-draft session: locks the resolved preset into the digest and calls its setup()

// ./ui
interface SessionPresetSelection {
  readonly presets: ComputedRef<readonly ChatPreset[]>;
  readonly selectedPreset: ComputedRef<ChatPreset | undefined>;
  readonly preset: WritableComputedRef<string>; // current session Agent Preset ID (switchable in draft state)
  readonly isPresetLocked: ComputedRef<boolean>; // true when the session has history, is running, or is not a draft
}

class UiAgentPresetService {
  readonly presets: ComputedRef<readonly ChatPreset[]>;
  readonly selectedPreset: ComputedRef<ChatPreset | undefined>;
  readonly preset: WritableComputedRef<string>;
  forSession(sessionId: SessionId): SessionPresetSelection;
}

// ./workbench
function useAgentPresetHeaderSelectorSlot(): void; // registers the Composer header Preset selector slot
function useAgentPresetLockedBadgeSlot(): void; // registers the Composer left-side Preset locked badge slot
```

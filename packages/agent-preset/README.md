```ts
type AgentPresetId = Branded<"AgentPresetId">;

interface AgentPresetIcon {
  readonly src: string; // image URL or data URL
  readonly monochrome?: boolean; // when true, uses alpha as a mask with the current text color
}

const DEFAULT_AGENT_PRESET_ICON: AgentPresetIcon;

// Extensible: concrete persistable agent presets extend AgentPreset via @variant.
abstract class AgentPreset extends ExtensibleVariants {
  readonly id: AgentPresetId;
  readonly modulePath?: FsPath; // optional source module path; enables on-demand loading via ModuleLoaderService when restored as a fallback placeholder
  abstract readonly name: string;
  abstract readonly description: string;
  abstract readonly icon: AgentPresetIcon;
  prepare(): void; // prepares lightweight capabilities (e.g. slash commands) in the current session EffectScope; disposed and rebuilt on preset switch
  abstract setup(): void; // sets up the preset in the current agent EffectScope
}

class AgentPresetRegistry {
  readonly presets: ReadonlyMap<AgentPresetId, AgentPreset>;
  readonly defaultId: ComputedRef<AgentPresetId | undefined>; // earliest currently registered preset ID
  usePreset(preset: AgentPreset): void; // registers in the current EffectScope and unregisters on dispose
}

// ./types
const sessionPresetField: FieldKey<SessionDigest, AgentPreset>;

// ./setups
function useAgentPresetModule(path: FsPath): void; // loads a preset module via ModuleLoaderService, attaches modulePath, and registers its default-exported AgentPreset
function useAgentPresetStateSyncHandlers(): void; // registers global AgentPresetStateSyncContract
function useAgentPresetSessionSetupHook(): void; // registers session-level AgentPresetStateSyncContract and AgentPresetRpcContract hooks
function useAgentPresetPrepareHook(before?: (preset: AgentPreset | undefined) => void): void; // runs the optional hook before prepare() in the same setup so presets can override defaults, including in drafts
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

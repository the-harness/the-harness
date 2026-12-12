```ts
type SettingsCategory = "all" | (string & {});
type SettingsScope = "global" | "harness";

interface SettingsTargetHarness {
  readonly harnessId: string;
  readonly name: string;
  readonly location?: string;
  readonly connected?: boolean;
}

interface SettingsHarnessHost {
  readonly harnesses: ComputedRef<readonly SettingsTargetHarness[]>;
  readonly defaultHarnessId: ComputedRef<string | undefined>;
  scope(harnessId: string): Scope;
}

interface SettingsSectionDefinition {
  readonly id: string; // Contributions with the same id merge into the same category
  readonly label?: string;
  readonly component: Component;
  readonly display?: "inline" | "full" | "exclusive"; // Default "inline"; "exclusive" mounts only when selected individually
  readonly search?: "rows" | "section" | false; // Default "rows"
  readonly scope?: SettingsScope; // Default "global"; "harness" switches with target Harness scope
}

interface ResolvedSettingsSection {
  readonly id: string;
  readonly label: string;
  readonly contributions: readonly SettingsSectionDefinition[]; // Items in the same category retain their respective scopes
  readonly display: "inline" | "full" | "exclusive";
  readonly search: "rows" | "section" | false;
  readonly hasHarnessSettings: boolean; // Category contains target Harness settings
}

const AppearanceSettingsSlot: UiSlot // Appearance controls; the default slot renders the built-in fallback.

class UiSettingsService {
  readonly request: ShallowRef<{ readonly category?: SettingsCategory; readonly harnessId?: string; readonly seq: number } | undefined>;
  readonly targetHarnessId: Ref<string | undefined>;
  readonly harnessHost: ShallowRef<SettingsHarnessHost | undefined>;
  readonly sections: ComputedRef<readonly ResolvedSettingsSection[]>; // Aggregated settings categories in registration order
  open(category?: SettingsCategory, harnessId?: string): void; // Open global settings and switch to the given category and target Harness
  useHarnessHost(host: SettingsHarnessHost): void; // Mount multi-Harness scope provider in current EffectScope
  use(section: SettingsSectionDefinition): void; // Register settings category in current EffectScope; auto-unmounts with Scope
}

const LayoutSettingsSection: Component; // Workbench layout settings section component
const SettingsPanel: Component<{
  inDialog?: boolean; // Renders under the dialog's own title.
  category?: SettingsCategory;
  search?: string; // Current search query; shareable between dialog and editor.
  onReset?: () => void;
  onSidebarSide?: (side: "left" | "right") => void;
  onOpenPanel?: (id: string) => void;
}>

// Instance methods exposed by SettingsPanel.
interface SettingsPanelInstance {
  focus(): void; // Focus search box; preserves focus already held inside model provider section.
  focusSearch(): void; // Focus search box.
}
```

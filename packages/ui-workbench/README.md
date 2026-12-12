```ts
defineUiSlot<TProps extends object = Record<string, never>>(): UiSlot<TProps>
const ChatInputNotificationSlot: UiSlot<{ readonly sessionId?: SessionId }>
const StatusBarSlot: UiSlot
const ViewProgressSlot: UiSlot<{ readonly viewId: string }> // Workbench view header progress.
const WorkbenchViewPart: Component<{
  part: ViewPartId;
  onMenu?: (event: MouseEvent | KeyboardEvent, viewId: string) => void;
}> // Renders a view Part: title or view switcher bar, title actions, and view content; #header / #footer slots

type PanelTitleAction = WorkbenchAction | {
  id: string;
  title: string;
  icon: string;
  menu: () => readonly ResolvedMenuGroup[]; // Open menu next to view title button
};

interface PanelDefinition {
  id: string;
  title: string;
  icon: string;
  component: Component;
  location: "left" | "right" | "below" | "within";
  presentation?: "editor" | "view";
  primary?: boolean; // Pinned first in main editor area; cannot be closed or dragged
  titleActions?: PanelTitleAction[];
}

interface TabMenuContext {
  readonly tabId: string;
  readonly afterClose?: () => void; // Restore view focus after close action completes
}

type WorkbenchMenuTarget =
  | { readonly area: "titlebar" | "activityBar" | "statusbar" }
  | { readonly area: "view"; readonly panelId: string };

type WorkbenchMenuContext = WorkbenchMenuTarget & {
  readonly region?: "left" | "right" | "below";
  readonly visibleRegions: ReadonlySet<string | undefined>;
  readonly visiblePanels: ReadonlySet<string>;
  readonly panels: readonly PanelDefinition[];
  readonly statusItems: readonly { readonly id: string; readonly name?: string; readonly text: string }[];
  readonly hiddenStatusItems: readonly string[];
  readonly toggleRegion: (region: "left" | "right" | "below") => void;
  readonly togglePanel: (id: string) => Promise<void>;
  readonly toggleStatusItem: (id: string) => Promise<void>;
  readonly setActivityBarPosition: (position: "default" | "top" | "bottom" | "hidden") => Promise<void>;
  readonly resetLayout: () => void;
};

interface CodeMenuContext {
  readonly code: string;
  readonly language: string;
  readonly selection: string;
  readonly selectAll: () => void;
}

type ViewPartId = "left" | "right" | "below";

interface ViewPartState {
  readonly views: readonly string[]; // Views opened in this Part, in switcher bar order
  readonly active: string | undefined;
  readonly visible: boolean; // User intent; narrow-screen auto-hide does not overwrite it
}

viewPartOf(panel: PanelDefinition | undefined): ViewPartId | undefined // Part owning the view; returns undefined for editors

const WorkbenchPanelVisibility: InjectionKey<Readonly<Ref<boolean>>>; // Current view visibility state provided by WorkbenchViewPart

// Extensible interface: contribute panel title bar actions
interface UiWorkbenchHooks {
  readonly panelTitleActions: HookSlot<string, readonly PanelTitleAction[]>; // Contribute panel title bar actions by panelId
}

interface WorkbenchShortcuts {
  readonly openSettings: KeybindingHandle;
  readonly openKeybindings: KeybindingHandle;
  readonly commandPalette: KeybindingHandle;
  readonly toggleSidebar: KeybindingHandle;
  readonly toggleBottomPanel: KeybindingHandle;
}

class UiWorkbenchService {
  readonly hooks: UiWorkbenchHooks;
  readonly shortcuts: WorkbenchShortcuts | undefined;
  readonly codeMenu: Menu<CodeMenuContext, "clipboard">; // Scoped menus for read-only code blocks.
  readonly manageMenu: Menu<ManageMenuContext, "settings" | "commands">; // Manage gear button menu; supports extension contributions
  readonly activityBarMenu: Menu<WorkbenchMenuContext, "position">; // Activity Bar Position submenu
  readonly menu: Menu<WorkbenchMenuContext, "views" | "activity" | "position" | "visibility" | "reset">; // Scoped workbench context-menu contributions.
  readonly extensions: ReadonlyMap<string, WorkbenchExtension>; // Reactive view; members managed by registering scope
  readonly themePreference: Ref<"system" | "dark" | "light">; // Persistent color scheme preference; system follows OS
  readonly theme: ComputedRef<"dark" | "light">; // Current color scheme resolved from preference and OS
  setThemeKind(kind: "dark" | "light" | undefined): void; // Active appearance source determines base scheme; undefined falls back to preference and OS
  readonly sidebarLocation: Ref<"left" | "right">;
  readonly activityBarLocation: Ref<"default" | "top" | "bottom" | "hidden">; // Persistent activity bar position, synced across tabs
  use(extension: WorkbenchExtension): void; // Register extension in current EffectScope; auto-unmounts with Scope
  readonly parts: { readonly [P in ViewPartId]: ViewPartState }; // Persistent sidebar and bottom panel state
  registerSecondarySource(source: () => SecondarySidebarService): void; // Register SecondarySidebarService source for active workspace
  readonly revealedPart: ShallowRef<{ readonly part: ViewPartId } | undefined>; // Most recent explicit request to reveal a Part
  panels(): PanelDefinition[];
  open(panelId: string): void; // Opens view in its Part and reveals it; opens editor in editor area
  close(panelId: string): void;
  showPart(part: ViewPartId): void;
  hidePart(part: ViewPartId): void;
  resetParts(): void;
  setSidebarPosition(side: "left" | "right"): void;
  toggleSidebarPosition(): void;
  registerFileIconResolver(resolver: FileIconResolver): () => void;
  getFileIconClass(name: string, options?: { isDir?: boolean; isExpanded?: boolean }): string | undefined;
  registerEditorTitleActions(provider: (descriptor: TabDescriptor | undefined) => readonly WorkbenchAction[]): () => void;
  getEditorTitleActions(descriptor: TabDescriptor | undefined): WorkbenchAction[];
  attach(api: DockviewApi): void;
  readonly primaryTarget: ShallowRef<PrimaryViewTarget | undefined>;
  readonly primaryView: ComputedRef<PrimaryViewMatch | undefined>;
  usePrimary(contribution: PrimaryViewContribution): void; // Register primary slot view contribution; auto-unmounts with Scope
  openPrimary(kind: string, id?: string): void; // Switch primary slot target and focus primary slot tab
  clearPrimary(): void;
}

const PRIMARY_PANEL_ID = "primary";

interface PrimaryViewTarget {
  readonly kind: string;
  readonly id?: string;
}

interface PrimaryViewMatch {
  readonly title: string;
  readonly icon: string;
  readonly component: Component;
  readonly props?: Record<string, unknown>;
  readonly titleActions?: readonly PanelTitleAction[];
}

interface PrimaryViewContribution {
  readonly id: string;
  readonly priority: number;
  resolve(target: PrimaryViewTarget | undefined): PrimaryViewMatch | undefined;
}
```

```ts
export type PanelTitleAction = (WorkbenchAction & {
  buttonRef?: (button: HTMLButtonElement | null) => void; // Receives the mounted title button and null on unmount.
}) | {
  id: string;
  title: string;
  icon: string;
  menu: () => readonly ResolvedMenuGroup[];
};
```

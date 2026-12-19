```ts
type SidebarSide = "left" | "right";

// Extensible interface: contribute sidebar panel or section title bar actions
interface SidebarHooks {
  readonly titleActions: HookSlot<string, readonly ViewTitleAction[]>; // Contribute title bar actions by panel or section id
}

interface SidebarBaseState {
  visible: boolean;
  viewOrder: readonly string[];
  activityBarLocation: ActivityBarLocation;
  side: SidebarSide;
}

interface UiSidebar {
  readonly hooks: SidebarHooks;
  readonly active: ComputedRef<string | undefined>; // Currently active sidebar view id
  readonly visible: ComputedRef<boolean>; // Whether the sidebar is visible
  readonly activityBarLocation: Ref<ActivityBarLocation>; // Persisted activity bar placement
  readonly side: Ref<SidebarSide>; // Persisted sidebar side placement
  readonly revealed: ShallowRef<object | undefined>; // Fresh token emitted on show() or open() to trigger reveal
  usePanel(panel: ViewPanel): void; // Register a sidebar panel for the active EffectScope
  useActivity(activity: ActivityBarContribution): void; // Register an activity bar contribution for the active EffectScope
  useSection(section: ViewSection): void; // Register a sidebar section for the active EffectScope
  panels(): ViewPanel[]; // Registered panels with titleActions hooks applied, sorted by persisted viewOrder
  activities(): ActivityBarContribution[]; // Merged panels and registered activities in persisted viewOrder
  sections(panelId: string): ViewSection[]; // Registered sections for panelId with titleActions hooks applied
  open(id: string): void; // Activate view id, show the sidebar, and emit revealed
  close(id: string): void; // Close or deactivate view id
  show(): void; // Show the sidebar and emit revealed
  hide(): void; // Hide the sidebar
  move(id: string, targetId: string, position: DropPosition): void; // Reorder persisted viewOrder relative to targetId
  reset(): void; // Reset active/view state, visible, and viewOrder while keeping side and activityBarLocation
}

class SidebarCore<TExtraFields extends StorageFields = Record<string, never>> {
  readonly hooks: SidebarHooks;
  readonly visible: ComputedRef<boolean>;
  readonly activityBarLocation: Ref<ActivityBarLocation>;
  readonly side: Ref<SidebarSide>;
  readonly revealed: ShallowRef<object | undefined>;
  readonly state: SidebarBaseState & StorageState<TExtraFields>;
  readonly registeredPanels: OrderedMap<string, ViewPanel>;
  readonly registeredActivities: OrderedMap<string, ActivityBarContribution>;
  readonly registeredSections: OrderedMap<string, ViewSection>;
  constructor(options: SidebarCoreOptions<TExtraFields>);
  hasView(id: string): boolean; // Whether id has a registered panel or non-action activity
  resetBase(): void; // Reset visible and viewOrder while keeping side and activityBarLocation
  usePanel(panel: ViewPanel): void;
  useActivity(activity: ActivityBarContribution): void;
  useSection(section: ViewSection): void;
  panels(): ViewPanel[];
  activities(): ActivityBarContribution[];
  sections(panelId: string): ViewSection[];
  show(): void;
  hide(): void;
  move(id: string, targetId: string, position: DropPosition): void;
}

const SidebarPart: Component<{
  views: readonly ViewPartItem[];
  activityBarViews: readonly ActivityBarContribution[];
  visibleViews: ReadonlySet<string>;
  activeId: string | undefined;
  visible: boolean;
  activityBarLocation: ActivityBarLocation;
  partId: string;
  side: "left" | "right";
  tabbed?: boolean;
  tabsAriaLabel?: string;
  inert?: boolean;
  onSelect?: (id: string) => void;
  onActivate?: (id: string, keyboard: boolean) => void;
  onReorder?: (id: string, targetId: string, position: DropPosition) => void;
  onMenu?: (event: MouseEvent | KeyboardEvent, viewId?: string) => void;
  onActivityMenu?: (event: MouseEvent | KeyboardEvent) => void;
}>; // ViewPart combined with a top or bottom docked ActivityBar; exposes focusActivityBar(id?) and containsActivityBar(el)
```

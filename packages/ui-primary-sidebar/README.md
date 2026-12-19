```ts
class UiPrimarySidebarService implements UiSidebar {
  readonly hooks: SidebarHooks;
  readonly active: ComputedRef<string | undefined>; // Currently active primary sidebar view id
  readonly visible: ComputedRef<boolean>; // Whether the primary sidebar is visible
  readonly side: Ref<SidebarSide>; // Persisted primary sidebar side placement (default "left")
  readonly activityBarLocation: Ref<ActivityBarLocation>; // Persisted primary activity bar placement
  readonly revealed: ShallowRef<object | undefined>; // Fresh token emitted on show() or open() to trigger reveal
  usePanel(panel: ViewPanel): void; // Register a primary sidebar panel for the active EffectScope
  useActivity(activity: ActivityBarContribution): void; // Register a primary activity bar contribution for the active EffectScope
  useSection(section: ViewSection): void; // Register a primary sidebar section for the active EffectScope
  panels(): ViewPanel[]; // Registered panels with titleActions hooks applied, sorted by persisted viewOrder
  activities(): ActivityBarContribution[]; // Merged panels and registered activities in persisted viewOrder
  sections(panelId: string): ViewSection[]; // Registered sections for panelId with titleActions hooks applied
  open(id: string): void; // Activate registered view id, show the sidebar, and emit revealed
  close(id: string): void; // Clear active view if it matches id
  show(): void; // Show the sidebar and emit revealed
  hide(): void; // Hide the sidebar
  move(id: string, targetId: string, position: DropPosition): void; // Reorder persisted viewOrder relative to targetId
  reset(): void; // Clear active, visible, and viewOrder while keeping side and activityBarLocation
}

const PrimarySidebarPart: Component<{
  side: "left" | "right";
  visibleViews: ReadonlySet<string>;
  inert?: boolean;
  onActivate?: (id: string, keyboard: boolean) => void;
  onMenu?: (event: MouseEvent | KeyboardEvent) => void;
}>; // Primary sidebar view part bound to UiPrimarySidebarService; exposes focusActivityBar(id?) and containsActivityBar(el)
```

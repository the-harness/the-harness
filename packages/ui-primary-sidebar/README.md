```ts
class UiPrimarySidebarService implements UiSidebar {
  readonly hooks: SidebarHooks;
  readonly active: ComputedRef<string | undefined>; // Currently active primary sidebar view id
  readonly visible: ComputedRef<boolean>; // Whether the primary sidebar is visible
  readonly side: Ref<SidebarSide>; // Persisted primary sidebar side placement (default "left")
  readonly activityBarLocation: Ref<ActivityBarLocation>; // Persisted primary activity bar placement
  readonly revealed: ShallowRef<object | undefined>; // Fresh token emitted on show() or open() to trigger reveal
  usePanel(panel: ViewPanel): void; // Register a primary sidebar panel and its activity item for the active EffectScope
  panels(): ResolvedViewPanel[]; // Visible registered panels with reactive fields resolved and titleActions hooks applied, sorted by persisted viewOrder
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

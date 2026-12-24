```ts
class UiSecondarySidebarService implements UiSidebar {
  readonly hooks: SidebarHooks;
  readonly views: ComputedRef<readonly string[]>; // Global MRU stack of opened secondary sidebar view IDs
  readonly active: ComputedRef<string | undefined>; // First MRU view ID currently registered
  readonly visible: ComputedRef<boolean>; // Whether the secondary sidebar is visible
  readonly side: Ref<SidebarSide>; // Persisted secondary sidebar side placement (default "right")
  readonly activityBarLocation: Ref<ActivityBarLocation>; // Persisted secondary activity bar placement
  readonly revealed: ShallowRef<object | undefined>; // Fresh token emitted on show() or open() to trigger reveal
  childScope(): Descriptor<UiSecondarySidebarService>; // Return derived-scope secondary sidebar descriptor for child Scope provide
  usePanel(panel: ViewPanel): void; // Register a secondary sidebar panel and its activity item for the active EffectScope
  panels(): ResolvedViewPanel[]; // Visible registered panels with reactive fields resolved and titleActions hooks applied, sorted by persisted viewOrder
  open(id: string): void; // Promote registered id to front of MRU stack, show sidebar, and emit revealed
  close(id: string): void; // Remove id from the MRU stack if present
  show(): void; // Show the sidebar and emit revealed
  hide(): void; // Hide the sidebar
  move(id: string, targetId: string, position: DropPosition): void; // Reorder persisted viewOrder relative to targetId
  reset(): void; // Clear views, hide sidebar, and reset viewOrder while keeping side and activityBarLocation
}

const SecondarySidebarPart: Component<{
  side: "left" | "right";
  visibleViews: ReadonlySet<string>;
  inert?: boolean;
  onActivate?: (id: string, keyboard: boolean) => void;
  onMenu?: (event: MouseEvent | KeyboardEvent, viewId?: string) => void;
  onActivityMenu?: (event: MouseEvent | KeyboardEvent) => void;
}>; // Secondary sidebar view part bound to UiSecondarySidebarService; exposes focusActivityBar(id?) and containsActivityBar(el)
```

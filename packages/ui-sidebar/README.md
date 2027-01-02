```ts
type SidebarSide = "left" | "right";

// Extensible interface: contribute sidebar panel title bar actions
interface SidebarHooks {
  readonly titleActions: HookSlot<string, readonly ViewTitleAction[]>; // Contribute title bar actions by panel id
}

interface UiSidebar {
  readonly hooks: SidebarHooks;
  readonly active: ComputedRef<string | undefined>; // First MRU non-null view ID currently registered
  readonly visible: ComputedRef<boolean>; // Whether the first available MRU entry is non-null
  readonly views: ComputedRef<readonly string[]>; // Non-null view IDs in MRU order
  readonly activityBarLocation: Ref<ActivityBarLocation>; // Persisted activity bar placement
  readonly side: Ref<SidebarSide>; // Persisted sidebar side placement
  readonly revealed: ShallowRef<object | undefined>; // Fresh token emitted on show() or open() to trigger reveal
  usePanel(panel: ViewPanel): void; // Register a sidebar panel and its activity item for the active EffectScope
  panels(): ResolvedViewPanel[]; // Visible registered panels with reactive fields resolved and titleActions hooks applied, sorted by persisted viewOrder
  open(id: string): void; // Move registered view id to front of MRU stack and emit revealed
  close(id: string): void; // Remove view id from MRU stack
  show(): void; // Move active or first available view to front of MRU stack and emit revealed
  hide(): void; // Move null (closed) sentinel to front of MRU stack
  move(id: string, targetId: string, position: DropPosition): void; // Reorder persisted viewOrder relative to targetId
  reset(): void; // Clear active MRU stack and viewOrder while keeping side and activityBarLocation
}

interface SidebarCoreOptions {
  readonly storageKey: string;
  readonly defaultActivityBarLocation: ActivityBarLocation;
  readonly defaultSide: SidebarSide;
}

class SidebarCore implements UiSidebar {
  constructor(options: SidebarCoreOptions | { readonly parent: SidebarCore });
  createChild(): SidebarCore; // Create a child SidebarCore sharing layout state while owning scoped panel registrations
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

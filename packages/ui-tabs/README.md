```ts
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
  readonly titleActions?: readonly ViewTitleAction[];
}

abstract class TabDescriptor extends ExtensibleVariants {
  abstract get key(): string;
  abstract get defaultTitle(): string;
  validate?(): void; // Optional hook invoked during layout restore before mounting.
  pinned: boolean;
}

class TabContext<T extends TabDescriptor = TabDescriptor> {
  readonly tab: TabInstance<T>;
  get descriptor(): T;
}

interface TabInstance<T extends TabDescriptor = TabDescriptor> {
  readonly tabId: string;
  readonly descriptor: T;
  readonly scope: Scope;
  title: string;
  dirty: boolean;
  pinned: boolean;
  readonly visible: boolean;
  resource?: { readonly uri: string; readonly owner?: string }; // Resource for scoped label decorations
}

interface TabRenderer<T extends TabDescriptor = TabDescriptor> {
  descriptor: VariantConstructor<T>;
  component: Component;
  icon?: string | ((descriptor: T) => string);
  titleActions?: readonly ViewTitleAction[];
}

interface OpenTabOptions {
  groupId?: MaybeRefOrGetter<string | undefined>; // Resolved each time the panel mounts, before split fallback.
  split?: {
    direction: TabDirection;
    referenceGroupId?: string;
    belowWhenNarrowerThan?: number;
  };
  preserveFocus?: boolean;
  pinned?: boolean;
  reuseExisting?: boolean;
  keepMounted?: boolean; // Keep tab content mounted when hidden.
  when?: MaybeRefOrGetter<boolean>; // Reactive visibility predicate; false hides the panel without disposing the tab.
}

/** Extensible interface: contribute editor tab title bar actions, primary view resolution, and tab visibility. */
interface TabsHooks {
  readonly titleActions: HookSlot<TabDescriptor | undefined, readonly ViewTitleAction[]>;
  readonly primaryView: HookSlot<PrimaryViewTarget | undefined, PrimaryViewMatch | undefined>;
  readonly when: HookSlot<TabDescriptor, MaybeRefOrGetter<boolean> | undefined>;
}

class UiTabsService {
  readonly hooks: TabsHooks;
  readonly tabs: ReadonlyMap<string, TabInstance>;
  readonly groups: ComputedRef<readonly TabGroupSnapshot[]>;
  readonly revealed: ShallowRef<{ readonly panelId: string } | undefined>;
  readonly primaryGroupId: ComputedRef<string | undefined>;
  readonly primaryTarget: ShallowRef<PrimaryViewTarget | undefined>;
  readonly primaryView: ComputedRef<PrimaryViewMatch | undefined>;
  readonly menu: Menu<TabMenuContext>;
  readonly moveMenu: Menu<TabMenuContext>;
  useRenderer<T extends TabDescriptor>(renderer: TabRenderer<T>): void;
  titleActions(panelId: string | undefined): ViewTitleAction[];
  openPrimary(kind?: string, id?: string): void; // Ensure primary tab is mounted and revealed; updates target when kind is provided
  open<T extends TabDescriptor>(descriptor: T, options?: OpenTabOptions): TabInstance<T>;
  updateDescriptor(tabId: string, nextDescriptor: TabDescriptor): void; // Updates reactive tab descriptor, Dockview params, and tabMemory key.
  reveal(panelId: string, options?: { preserveFocus?: boolean }): void; // Can select a tab without activating its group.
  close(id: string): void;
  attach(api: DockviewApi): () => void; // Attach Dockview instance and return release callback while preserving logical tabs.
  groupBounds(groupId: string): { left: number; top: number } | undefined; // Current group position in the viewport.
  groupForPanel(panelId: string): string | undefined;
  splitGroup(groupId: string, direction: TabDirection, options?: { copyActiveTab?: boolean }): string | undefined;
  move(tabId: string, targetGroupId: string, index?: number): void;
  moveToNewGroup(tabId: string, referenceGroupId: string, direction: TabDirection): string | undefined;
}

const TabsPart: Component<{ inert?: boolean; disableAutoResizing?: boolean; afterClose?: () => void }>;
const TabHeader: Component<{ params: IDockviewPanelHeaderProps }>;
const TabGroupActions: Component<{ params: IDockviewHeaderActionsProps }>;
const PanelHost: Component<{ params: IDockviewPanelProps }>;
function attachDockSashBehavior(container: HTMLElement): () => void;
```

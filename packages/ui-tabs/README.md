```ts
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
  readonly primary: boolean; // Non-closable, non-draggable, pinned to the start of the primary group, not persisted.
  readonly exclusive: boolean; // When active, fills the main area and projects away Dockview / Secondary Sidebar / Bottom Panel.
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

interface OpenPrimaryTabOptions {
  readonly exclusive?: boolean; // Fill the main area when active without entering the Dockview tab strip.
  readonly preserveFocus?: boolean;
  readonly keepMounted?: boolean;
  readonly when?: MaybeRefOrGetter<boolean>;
}

/** Extensible interface: contribute editor tab title bar actions and tab visibility. */
interface TabsHooks {
  readonly titleActions: HookSlot<TabDescriptor | undefined, readonly ViewTitleAction[]>;
  readonly when: HookSlot<TabDescriptor, MaybeRefOrGetter<boolean> | undefined>;
}

class UiTabsService {
  readonly hooks: TabsHooks;
  readonly tabs: ReadonlyMap<string, TabInstance>;
  readonly groups: ComputedRef<readonly TabGroupSnapshot[]>;
  readonly activeTab: ComputedRef<TabInstance | undefined>; // Currently active tab, including exclusive tabs
  readonly revealed: ShallowRef<{ readonly panelId: string } | undefined>;
  readonly primaryGroupId: ComputedRef<string | undefined>;
  readonly menu: Menu<TabMenuContext>;
  readonly moveMenu: Menu<TabMenuContext>;
  useRenderer<T extends TabDescriptor>(renderer: TabRenderer<T>): void;
  titleActions(panelId: string | undefined): ViewTitleAction[];
  open<T extends TabDescriptor>(descriptor: T, options?: OpenTabOptions): TabInstance<T>;
  openPrimary<T extends TabDescriptor>(id: string, descriptor: T, options?: OpenPrimaryTabOptions): TabInstance<T>; // Open or replace a named primary tab slot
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

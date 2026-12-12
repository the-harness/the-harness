```ts
abstract class TabDescriptor extends ExtensibleVariants<{ pinned?: boolean; key?: never; defaultTitle?: never }> {
  abstract readonly type: string;
  readonly key?: string;
  readonly defaultTitle?: string;
  readonly pinned?: boolean;
}

class TabContext<T extends TabDescriptor = TabDescriptor> {
  readonly tab: TabInstance<T>;
  readonly scope: Scope;
  setTitle(title: string): void;
  setIcon(icon: string): void;
  setDirty(dirty: boolean): void;
  close(): void;
}

interface OpenTabOptions {
  groupId?: string;
  split?: {
    direction: TabDirection;
    referenceGroupId?: string;
    belowWhenNarrowerThan?: number;
  };
  preserveFocus?: boolean;
  pinned?: boolean;
  reuseExisting?: boolean;
  keepMounted?: boolean; // Keep tab content mounted when hidden.
}

class UiTabsService {
  readonly tabs: ReadonlyMap<string, TabInstance>;
  readonly groups: ComputedRef<readonly TabGroupSnapshot[]>;
  readonly activeTab: ComputedRef<TabInstance | undefined>;
  readonly menu: Menu<TabMenuContext>;
  readonly moveMenu: Menu<TabMenuContext>;
  useRenderer<T extends TabDescriptor>(renderer: TabRenderer<T>): void;
  open<T extends TabDescriptor>(descriptor: T, options?: OpenTabOptions): TabInstance<T>;
  close(id: string): void;
  readonly primaryPanelId: Ref<string | undefined>;
  readonly primaryGroupId: ComputedRef<string | undefined>;
  activate(id: string): void;
  splitGroup(groupId: string, direction: TabDirection, options?: { copyActiveTab?: boolean }): string | undefined;
  moveToNewGroup(tabId: string, sourceGroupId: string, direction: TabDirection): void;
}
```

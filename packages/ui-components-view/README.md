```ts
type ActivityBarLocation = "side" | "top" | "bottom";

type ViewTitleAction =
  | {
      id: string;
      title: string;
      icon: string;
      shortcut?: MenuShortcut;
      active?: MaybeRefOrGetter<boolean>;
      run: () => void;
      buttonRef?: (button: HTMLButtonElement | null) => void; // Receives the mounted title button and null on unmount
    }
  | {
      id: string;
      title: string;
      icon: string;
      menu: MaybeRefOrGetter<readonly ResolvedMenuGroup[]>; // Open menu next to view title button
    };

type ActivityBarContribution =
  | {
      id: string;
      title: string;
      icon: string;
    }
  | ViewTitleAction; // Entries without run/menu select a view; actions and menus preserve selection

interface ViewSection {
  readonly id: string;
  readonly panelId: string;
  readonly title: string;
  readonly component: Component;
  readonly titleActions?: readonly ViewTitleAction[];
}

interface ViewPanel {
  readonly id: string;
  readonly title: MaybeRefOrGetter<string>;
  readonly icon: MaybeRefOrGetter<string>;
  readonly component?: Component;
  readonly titleActions?: MaybeRefOrGetter<readonly ViewTitleAction[]>;
  readonly when?: MaybeRefOrGetter<boolean>;
}

interface ResolvedViewPanel extends ViewPanel {
  readonly title: string;
  readonly icon: string;
  readonly titleActions?: readonly ViewTitleAction[];
}

interface ViewPartItem {
  readonly id: string;
  readonly title: string;
  readonly component?: Component;
  readonly titleActions?: readonly ViewTitleAction[];
  readonly sections?: readonly ViewSection[];
}

type DropPosition = "before" | "after";

const ViewVisibility: InjectionKey<Readonly<Ref<boolean>>>; // Current view visibility state provided by ViewPart
const ViewProgressSlot: UiSlot<{ readonly viewId: string }>; // View header progress slot

const ViewPart: Component<{
  views: readonly ViewPartItem[];
  activeId: string | undefined;
  visible: boolean;
  partId: string;
  tabbed?: boolean;
  tabsAriaLabel?: string;
  onSelect?: (id: string) => void;
  onMenu?: (event: MouseEvent | KeyboardEvent, viewId: string) => void;
}>; // Stateless view part container with native section rendering; #header and #footer slots

const ActivityBar: Component<{
  position: ActivityBarLocation;
  side: "left" | "right";
  views: readonly ActivityBarContribution[];
  visible: ReadonlySet<string>;
  onActivate?: (id: string, keyboard: boolean) => void;
  onReorder?: (id: string, targetId: string, position: DropPosition) => void;
}>; // Stateless activity bar with drag-and-drop reordering
```

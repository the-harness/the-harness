import { Menu, MenuAction, MenuSubmenu } from "@harness/ui-menu";
import type { ActivityBarLocation } from "@harness/ui-components-view";
import type { KeybindingHandle } from "@harness/ui-keybindings";
import type { UiPrimarySidebarService } from "@harness/ui-primary-sidebar";
import type { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import type { Ref } from "vue";
import type { ViewPartId } from "./workbenchLayout.ts";

export interface ActivityBarPositionContext {
  readonly setActivityBarPosition: (position: ActivityBarLocation) => Promise<void>;
}

export interface TitlebarMenuContext extends ActivityBarPositionContext {
  readonly visibleRegions: ReadonlySet<ViewPartId | "editor">;
  readonly toggleRegion: (region: ViewPartId) => void;
  readonly resetLayout: () => void;
}

export interface PrimarySidebarMenuContext extends ActivityBarPositionContext {
  readonly visible: boolean;
  readonly toggle: () => void;
}

export interface ViewPartMenuContext {
  readonly region: "right" | "below";
  readonly panels: readonly { readonly id: string; readonly title: string }[];
  readonly visiblePanels: ReadonlySet<string>;
  readonly togglePanel: (id: string) => Promise<void>;
  readonly hideRegion: () => void;
  readonly setActivityBarPosition?: (position: ActivityBarLocation) => Promise<void>;
}

export interface ManageMenuContext {
  readonly openSettings: () => void;
  readonly openKeybindings: () => void;
  readonly openCommands: () => void;
  readonly exclusiveSections: readonly { readonly id: string; readonly label: string }[];
  readonly openSettingsSection: (id: string) => void;
}

export interface ManageMenuShortcuts {
  readonly openSettings: KeybindingHandle;
  readonly openKeybindings: KeybindingHandle;
  readonly commandPalette: KeybindingHandle;
}

export function createActivityBarPositionMenu(sidebar: {
  readonly activityBarLocation: Ref<ActivityBarLocation>;
}) {
  return new Menu({
    position: (context: ActivityBarPositionContext) =>
      ([
        { value: "side", label: "Side" },
        { value: "top", label: "Top" },
        { value: "bottom", label: "Bottom" },
      ] as const).map(
        (position) =>
          MenuAction.create({
            id: position.value,
            label: position.label,
            type: "radio",
            checked: sidebar.activityBarLocation.value === position.value,
            run: () => context.setActivityBarPosition(position.value),
          }),
      ),
  });
}

export function createTitlebarMenu(activityBarMenu: Menu<ActivityBarPositionContext>) {
  return new Menu({
    views: (context: TitlebarMenuContext) => [
      MenuAction.create({
        id: "primary",
        label: "Primary Side Bar",
        type: "checkbox",
        checked: context.visibleRegions.has("left"),
        run: () => context.toggleRegion("left"),
      }),
      MenuAction.create({
        id: "secondary",
        label: "Secondary Side Bar",
        type: "checkbox",
        checked: context.visibleRegions.has("right"),
        run: () => context.toggleRegion("right"),
      }),
      MenuAction.create({
        id: "panel",
        label: "Panel",
        type: "checkbox",
        checked: context.visibleRegions.has("below"),
        run: () => context.toggleRegion("below"),
      }),
    ],
    activity: (_context: TitlebarMenuContext) => [
      MenuSubmenu.create<MenuSubmenu<ActivityBarPositionContext>>({
        id: "activity-position",
        label: "Activity Bar Position",
        menu: activityBarMenu,
      }),
    ],
    reset: (context: TitlebarMenuContext) => [
      MenuAction.create({
        id: "reset-layout",
        label: "Reset Layout",
        run: context.resetLayout,
      }),
    ],
  });
}

export function createPrimarySidebarMenu(
  primarySidebar: Pick<UiPrimarySidebarService, "side">,
  activityBarMenu: Menu<ActivityBarPositionContext>,
  toggleSidebarShortcut?: KeybindingHandle,
) {
  return new Menu({
    activity: (_context: PrimarySidebarMenuContext) => [
      MenuSubmenu.create<MenuSubmenu<ActivityBarPositionContext>>({
        id: "activity-position",
        label: "Activity Bar Position",
        menu: activityBarMenu,
      }),
    ],
    position: (_context: PrimarySidebarMenuContext) => [
      MenuAction.create({
        id: "move-sidebar",
        label:
          primarySidebar.side.value === "left"
            ? "Move Primary Side Bar Right"
            : "Move Primary Side Bar Left",
        run: () => {
          primarySidebar.side.value =
            primarySidebar.side.value === "left" ? "right" : "left";
        },
      }),
    ],
    visibility: (context: PrimarySidebarMenuContext) => [
      MenuAction.create({
        id: "toggle-sidebar",
        label: context.visible ? "Hide primary sidebar" : "Show primary sidebar",
        shortcut: toggleSidebarShortcut,
        run: context.toggle,
      }),
    ],
  });
}

export function createViewPartMenu(
  secondarySidebar: Pick<UiSecondarySidebarService, "side">,
  secondaryActivityBarMenu?: Menu<ActivityBarPositionContext>,
) {
  return new Menu({
    views: (context: ViewPartMenuContext) =>
      context.panels.map(
        (panel) =>
          MenuAction.create({
            id: panel.id,
            label: panel.title,
            type: "checkbox",
            checked: context.visiblePanels.has(panel.id),
            run: () => context.togglePanel(panel.id),
          }),
      ),
    activity: (context: ViewPartMenuContext) =>
      context.region === "right" && secondaryActivityBarMenu && context.setActivityBarPosition
        ? [
            MenuSubmenu.create<MenuSubmenu<ActivityBarPositionContext>>({
              id: "activity-position",
              label: "Activity Bar Position",
              menu: secondaryActivityBarMenu,
            }),
          ]
        : [],
    position: (context: ViewPartMenuContext) =>
      context.region === "right"
        ? [
            MenuAction.create({
              id: "move-secondary-sidebar",
              label:
                secondarySidebar.side.value === "left"
                  ? "Move Secondary Side Bar Right"
                  : "Move Secondary Side Bar Left",
              run: () => {
                secondarySidebar.side.value =
                  secondarySidebar.side.value === "left" ? "right" : "left";
              },
            }),
          ]
        : [],
    visibility: (context: ViewPartMenuContext) => [
      MenuAction.create({
        id: "hide-region",
        label: context.region === "below" ? "Hide Panel" : "Hide Secondary Side Bar",
        run: context.hideRegion,
      }),
    ],
  });
}

export function createManageMenu(shortcuts?: ManageMenuShortcuts) {
  return new Menu({
    settings: (context: ManageMenuContext) => [
      MenuAction.create({
        id: "settings",
        label: "Settings",
        shortcut: shortcuts?.openSettings,
        run: context.openSettings,
      }),
      MenuAction.create({
        id: "keybindings",
        label: "Keyboard Shortcuts",
        shortcut: shortcuts?.openKeybindings,
        run: context.openKeybindings,
      }),
      ...context.exclusiveSections.map(
        (section) =>
          MenuAction.create({
            id: `settings-${section.id}`,
            label: section.label,
            run: () => context.openSettingsSection(section.id),
          }),
      ),
    ],
    commands: (context: ManageMenuContext) => [
      MenuAction.create({
        id: "commands",
        label: "Command Palette…",
        shortcut: shortcuts?.commandPalette,
        run: context.openCommands,
      }),
    ],
  });
}

import type { IDockviewPanel } from "dockview-vue";
import { Menu, MenuAction, MenuSubmenu } from "@harness/ui-menu";
import type { UiTabsService } from "./tabs.ts";
import type { TabDirection } from "./types.ts";

export interface TabMenuContext {
  readonly tabId: string;
  readonly afterClose?: () => void;
}

export function createTabMenu(
  tabs: Pick<UiTabsService, "groups" | "tabs" | "close" | "splitGroup">,
  getPanel: (id: string) => IDockviewPanel | undefined,
  moveMenu: Menu<TabMenuContext>,
) {
  return new Menu({
    close: (context: TabMenuContext) => {
      void tabs.groups.value;
      const panel = getPanel(context.tabId);
      if (!panel) return [];
      const ids = panel.group.panels.map((item) => item.id);
      const index = ids.indexOf(panel.id);
      const isPrimaryTab = (id: string) => Boolean(tabs.tabs.get(id)?.primary);
      const isPrimary = isPrimaryTab(panel.id);
      const closableIds = ids.filter((id) => !isPrimaryTab(id));
      const closableOtherIds = closableIds.filter((id) => id !== panel.id);
      const closableRightIds = ids.slice(index + 1).filter((id) => !isPrimaryTab(id));
      const closableLeftIds = ids.slice(0, index).filter((id) => !isPrimaryTab(id));
      const close = (targets: readonly string[]) => {
        targets.forEach((id) => tabs.close(id));
        context.afterClose?.();
      };
      return [
        MenuAction.create({ id: "close", label: "Close", disabled: isPrimary, run: () => close([panel.id]) }),
        MenuAction.create({ id: "close-others", label: "Close Others", disabled: closableOtherIds.length === 0, run: () => close(closableOtherIds) }),
        MenuAction.create({ id: "close-right", label: "Close to the Right", disabled: closableRightIds.length === 0, run: () => close(closableRightIds) }),
        MenuAction.create({ id: "close-left", label: "Close to the Left", disabled: closableLeftIds.length === 0, run: () => close(closableLeftIds) }),
        MenuAction.create({ id: "close-all", label: "Close All", disabled: closableIds.length === 0, run: () => close(closableIds) }),
      ];
    },
    layout: (context: TabMenuContext) => {
      void tabs.groups.value;
      const panel = getPanel(context.tabId);
      if (!panel) return [];
      const isPrimary = Boolean(tabs.tabs.get(panel.id)?.primary);
      const split = (direction: TabDirection) => {
        panel.api.setActive();
        tabs.splitGroup(panel.group.id, direction, { copyActiveTab: true });
      };
      return [
        MenuAction.create({ id: "split-right", label: "Split Right", disabled: isPrimary || !tabs.tabs.has(panel.id), run: () => split("right") }),
        MenuAction.create({ id: "split-down", label: "Split Down", disabled: isPrimary || !tabs.tabs.has(panel.id), run: () => split("down") }),
        ...(isPrimary ? [] : [MenuSubmenu.create<MenuSubmenu<TabMenuContext>>({ id: "move", label: "Move into New Group", menu: moveMenu })]),
      ];
    },
  });
}

export function createTabMoveMenu(
  tabs: Pick<UiTabsService, "groups" | "tabs" | "moveToNewGroup" | "primaryGroupId">,
  getPanel: (id: string) => IDockviewPanel | undefined,
) {
  return new Menu({
    directions: (context: TabMenuContext) => {
      void tabs.groups.value;
      const panel = getPanel(context.tabId);
      if (!panel || tabs.tabs.get(panel.id)?.primary) return [];
      const inPrimaryGroup = panel.group.id === tabs.primaryGroupId.value;
      return (["left", "right", "up", "down"] as const).map((direction) => MenuAction.create({
        id: direction,
        label: direction[0]!.toUpperCase() + direction.slice(1),
        disabled: direction === "left" && inPrimaryGroup,
        run: () => { tabs.moveToNewGroup(panel.id, panel.group.id, direction); },
      }));
    },
  });
}

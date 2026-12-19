export { UiTabsService } from "./tabs.ts";
export {
  PRIMARY_PANEL_ID,
  TabContext,
  TabDescriptor,
  type OpenTabOptions,
  type PrimaryViewMatch,
  type PrimaryViewTarget,
  type TabDirection,
  type TabGroupSnapshot,
  type TabInstance,
  type TabPosition,
  type TabRenderer,
  type TabsHooks,
} from "./types.ts";
export type { TabMenuContext } from "./menus.ts";
export { attachDockSashBehavior } from "./sash.ts";
export { default as TabHeader } from "./components/TabHeader.vue";
export { default as TabGroupActions } from "./components/TabGroupActions.vue";
export { default as TabsPart } from "./components/TabsPart.vue";
export { default as PanelHost } from "./panels/PanelHost.vue";

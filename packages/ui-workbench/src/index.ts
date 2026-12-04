export {
  ChatInputNotificationSlot,
  defineUiSlot,
  StatusBarSlot,
  ViewProgressSlot,
  type HookAnchor,
  type HookPosition,
  type UiSlot,
  type UiSlotComponent,
} from "./slots.ts";
export {
  TabContext,
  TabDescriptor,
  UiTabsService,
  type OpenTabOptions,
  type TabDirection,
  type TabInstance,
  type TabGroupSnapshot,
  type TabPosition,
  type TabMenuContext,
  type TabRenderer,
} from "@harness/ui-tabs";
export {
  createWorkbench,
  PRIMARY_PANEL_ID,
  UiWorkbenchService,
  viewPartOf,
  type PanelDefinition,
  type PanelTitleAction,
  type PrimaryViewContribution,
  type PrimaryViewMatch,
  type PrimaryViewTarget,
  type WorkbenchAction,
  type ViewPartId,
  type ViewPartState,
  type WorkbenchExtension,
  type WorkbenchMenuContext,
  type WorkbenchMenuTarget,
  type CodeMenuContext,
  type ManageMenuContext,
} from "./workbench.ts";

export { default as WorkbenchTab } from "./components/WorkbenchTab.vue";
export { default as WorkbenchEditorActions } from "./components/WorkbenchEditorActions.vue";
export { default as WorkbenchViewPart } from "./components/WorkbenchViewPart.vue";
export { default as PanelHost } from "./panels/PanelHost.vue";
export { attachDockSashBehavior } from "./workbench/sash.ts";

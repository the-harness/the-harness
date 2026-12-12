<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: WorkbenchLayout, ActivityBar, ContextMenu, Menu, Dialog, SidebarTitle, EditorTabs, StatusBar, Sash. Adaptation: Dockview supplies docking; Reka supplies sidebar menu focus and dismissal. Layout control order and state icons follow VS Code 1f8d8b21a2e98baccf533e6f453156b0a323ea84 layoutActions.ts. -->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import {
  computed,
  defineAsyncComponent,
  h,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowReactive,
  shallowRef,
  useTemplateRef,
  watch,
} from "vue";
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
  RovingFocusGroup,
  TooltipProvider,
} from "reka-ui";
import { useDebounceFn, useEventListener } from "@vueuse/core";
import { z } from "zod";
import {
  DockviewVue,
  GridviewVue,
  Orientation,
  themeDark,
  type DockviewApi,
  type DockviewReadyEvent,
  type DockviewWillDropEvent,
  type DockviewWillShowOverlayLocationEvent,
  type GridviewApi,
  type GridviewReadyEvent,
} from "dockview-vue";
import { ContextMenu, IconButton, MenuAction } from "@harness/ui-components-base";
import { useOptionalService, useScope } from "@harness/ui-di";
import { UiCommandsService } from "@harness/ui-commands";
import { CommandPalette, UiQuickAccessService } from "@harness/ui-quick-access";
import { UiKeybindingsService } from "@harness/ui-keybindings";
import { KeybindingsEditor, KeybindingsSettingsSection, useKeybindingsEditorShortcuts } from "@harness/ui-keybindings/ui";
import { UiNotificationService } from "@harness/ui-notifications";
import { OutputPanel } from "@harness/ui-output";
import { QuickInputModal } from "@harness/ui-quick-input";
import { UiSessionLauncherService } from "@harness/ui-session-launcher";
import { UiStatusBarService } from "@harness/ui-status-bar";
import { CrossTabSync, UiStorageService } from "@harness/ui-storage";
import { TerminalPanel, UiTerminalService } from "@harness/terminal/ui";
import { WebTransportConnection } from "@harness/transport-web/client";
import {
  attachDockSashBehavior,
  PanelHost,
  PRIMARY_PANEL_ID,
  StatusBarSlot,
  UiTabsService,
  UiWorkbenchService,
  viewPartOf,
  WorkbenchEditorActions,
  WorkbenchTab,
  WorkbenchViewPart,
  type ViewPartId,
  type WorkbenchAction,
  type WorkbenchMenuTarget,
  type TabMenuContext,
} from "@harness/ui-workbench";
import {
  LayoutSettingsSection,
  SettingsPanel,
  UiSettingsService,
  type SettingsCategory,
} from "@harness/ui-settings";
import {
  UiEditorService,
  FileEditorTabDescriptor,
  FileEditorView,
  DiffEditorTabDescriptor,
  DiffEditorView,
} from "@harness/ui-editor";
import { FilePickerHost } from "@harness/ui-file-picker";
import { UiWorkspaceService } from "@harness/ui-workspace";

import WorkbenchActivityBar from "./WorkbenchActivityBar.vue";
import { useQuickAccess } from "./quickAccess.ts";
import WorkbenchLayoutSlot from "./WorkbenchLayoutSlot.vue";
import {
  buildWorkbenchGrid,
  createWorkbenchLayout,
  slotOf,
  type LayoutSlot,
  type SavedWorkbenchLayout,
} from "./workbenchLayout.ts";
import { UiGatewayService } from "@harness/gateway/ui";
import WorkbenchManageMenu from "./WorkbenchManageMenu.vue";
import ConnectionStatus from "./ConnectionStatus.vue";
import ConversationStatus from "./ConversationStatus.vue";
import WorkbenchStatusItem from "./WorkbenchStatusItem.vue";

const HarnessesSettingsSection = defineAsyncComponent(
  () => import("./HarnessesSettingsSection.vue"),
);

const rootScope = useScope();

const workbench = rootScope.get(UiWorkbenchService);
const settings = rootScope.get(UiSettingsService);
const commandsService = rootScope.get(UiCommandsService);
const quickAccessService = useOptionalService(UiQuickAccessService);
const keybindings = rootScope.get(UiKeybindingsService);
const keybindingsEditorShortcuts = useKeybindingsEditorShortcuts(keybindings);
const statusBar = rootScope.get(UiStatusBarService);
const connection = rootScope.get(WebTransportConnection);
const gateway = rootScope.get(UiGatewayService);
const workspaceService = rootScope.get(UiWorkspaceService);
const launcher = rootScope.get(UiSessionLauncherService);
const notifications = rootScope.get(UiNotificationService);
const terminal = rootScope.get(UiTerminalService);
const storage = rootScope.get(UiStorageService);

const theme = workbench.theme;
const sidebarLocation = workbench.sidebarLocation;
const activityBarLocation = workbench.activityBarLocation;

settings.useHarnessHost({
  harnesses: computed(() =>
    gateway.harnesses.value.map((item) => ({
      harnessId: item.harnessId,
      name: item.name,
      location: item.location,
      connected: item.status === "connected",
    })),
  ),
  defaultHarnessId: gateway.defaultHarnessId,
  scope: (harnessId) => gateway.scope(harnessId),
});

settings.use({
  id: "layout",
  label: "Layout",
  component: LayoutSettingsSection,
});

settings.use({
  id: "harnesses",
  label: "Harnesses",
  display: "full",
  search: "section",
  scope: "global",
  component: HarnessesSettingsSection,
});

settings.use({
  id: "keybindings",
  label: "Keyboard Shortcuts",
  display: "full",
  search: "section",
  component: () => h(KeybindingsSettingsSection, { shortcuts: keybindingsEditorShortcuts }),
});

const shellShortcuts = keybindings.use(
  "workbench.shell",
  {
    quickOpen: {
      label: "Quick Open",
      key: "mod+p",
      capture: true,
      run: () => quickAccess.show(""),
    },
    quickCommands: {
      label: "Show All Commands",
      key: "mod+shift+p",
      capture: true,
      run: () => quickAccess.show(">"),
    },
    quickSymbols: {
      label: "Go to Symbol",
      key: "mod+shift+o",
      capture: true,
      run: () => quickAccess.show("@"),
    },
    quickLine: {
      label: "Go to Line",
      key: "ctrl+g",
      capture: true,
      run: () => quickAccess.show(":"),
    },
    newConversation: {
      label: "New Conversation",
      key: "mod+n",
      when: () => {
        const active = document.activeElement;
        return !(
          active instanceof HTMLElement &&
          (active.matches("input, textarea, select") || active.isContentEditable ||
            active.closest('[role="dialog"], [role="alertdialog"], [role="menu"]'))
        );
      },
      run: () => newConversation(),
    },
  },
  { category: "Workbench" },
);

const workbenchShortcuts = workbench.shortcuts!;
workbenchShortcuts.openSettings.use({ run: () => openSettings() });
workbenchShortcuts.openKeybindings.use({ run: () => void openKeybindingsInEditor() });
workbenchShortcuts.commandPalette.use({ run: () => quickAccess.show(">") });
workbenchShortcuts.toggleSidebar.use({ run: () => togglePart("left") });
workbenchShortcuts.toggleBottomPanel.use({ run: () => togglePart("below") });

workbench.manageMenu.groups.settings.use((_context, next) => [
  ...next(),
  new MenuAction({
    id: "keybindings",
    label: "Keyboard Shortcuts",
    shortcut: workbenchShortcuts.openKeybindings,
    run: () => void openKeybindingsInEditor(),
  }),
]);

keybindings.use({
  key: "Escape",
  when: () => !palette.value && !settingsOpen.value,
  run: (event) => {
    const inPopup =
      event.target instanceof Element &&
      event.target.closest('[role="menu"], [role="dialog"], [role="listbox"], [role="combobox"]');
    if (inPopup) return false;
    return layout.value?.dismiss() ?? false;
  },
});

const layoutKey = "harness.layout.v2";
const palette = ref(false);
const settingsOpen = ref(false);
const settingsCategory = ref<SettingsCategory>("all");
const settingsSearch = ref("");
const settingsPanel = ref<InstanceType<typeof SettingsPanel>>();
const settingsEditorPanel = ref<InstanceType<typeof SettingsPanel>>();
const keybindingsEditorRef = ref<{ focusSearch?: () => void }>();
let settingsDialog: HTMLElement | undefined;
let settingsReturnFocus: HTMLElement | undefined;
let settingsMovingToEditor = false;
const activePanel = ref("chat");
const viewRegions = computed(
  () =>
    new Map(
      workbench.panels().flatMap((panel) => {
        const part = viewPartOf(panel);
        return part ? [[panel.id, part] as const] : [];
      }),
    ),
);
const primaryViews = computed(() =>
  workbench.panels().filter((panel) => viewPartOf(panel) === "left"),
);
const secondaryViews = computed(() =>
  workbench.panels().filter((panel) => viewPartOf(panel) === "right"),
);
const defaultActivityBar = useTemplateRef<InstanceType<typeof WorkbenchActivityBar>>("defaultActivityBar");
const dockedActivityBars = useTemplateRef<InstanceType<typeof WorkbenchActivityBar>[]>("dockedActivityBars");
const manageMenu = useTemplateRef<InstanceType<typeof WorkbenchManageMenu>>("manageMenu");
const layout = shallowRef<ReturnType<typeof createWorkbenchLayout>>();
const visibleRegions = computed<ReadonlySet<ViewPartId | "editor">>(
  () => layout.value?.shown.value ?? new Set(),
);
const viewParts = ["left", "right", "below"] as const;
const visiblePanels = computed(
  () =>
    new Set(
      viewParts.flatMap((part) =>
        visibleRegions.value.has(part)
          ? workbench.parts[part].views.filter((id) => viewRegions.value.get(id) === part)
          : [],
      ),
    ),
);
const visibleSecondaryPanels = computed(
  () =>
    new Set(
      visibleRegions.value.has("right") && workbench.parts.right.active
        ? [workbench.parts.right.active]
        : [],
    ),
);
function partSlot(part: ViewPartId) {
  return layoutSlots[slotOf(part, sidebarLocation.value)];
}
const layoutSlots = shallowReactive<Partial<Record<LayoutSlot, HTMLElement>>>({});
const dockTheme = { ...themeDark, name: "harness", className: "dockview-theme-harness" };
let grid: GridviewApi | undefined;
let dock: DockviewApi | undefined;
let lastLocalLayout: string | undefined;
let lastEditorFocus: HTMLElement | undefined;
let draggingSource: { panelId?: string; groupId?: string } | null = null;
let disposables: { dispose(): void }[] = [];
const shellMenu = ref<InstanceType<typeof ContextMenu>>();
let menuPointerFocus: HTMLElement | undefined;
const shellMenuContext = shallowRef<WorkbenchMenuTarget>();
const statusVisibility = storage.use("core:ui-workbench:status-bar", {
  hidden: z.array(z.string()).default([]),
}, new CrossTabSync());
const leftStatusItems = computed(() => statusBar.leftItems.value.filter((item) => !statusVisibility.hidden.includes(item.id)));
const rightStatusItems = computed(() => statusBar.rightItems.value.filter((item) => !statusVisibility.hidden.includes(item.id)).toReversed());
const shellMenuGroups = computed(() => {
  const context = shellMenuContext.value;
  if (!context) return [];
  const region = context.area === "view" ? viewRegions.value.get(context.panelId)
    : context.area === "activityBar" ? "left" : undefined;
  if (context.area === "view" && !region) return [];
  return workbench.menu.resolve({
    ...context, region,
    visibleRegions: visibleRegions.value,
    visiblePanels: visiblePanels.value,
    panels: workbench.panels().filter((panel) => viewRegions.value.get(panel.id) === region),
    statusItems: [
      ...statusBar.leftItems.value, ...statusBar.rightItems.value,
      { id: "core:harness-connection", name: "Harness Connection", text: "" },
      { id: "core:run-status", name: "Conversation Activity", text: "" },
    ],
    hiddenStatusItems: statusVisibility.hidden,
    toggleRegion: togglePart,
    togglePanel: async (id) => {
      const restore = !!region && regionContainsFocus(region);
      if (visiblePanels.value.has(id)) workbench.close(id);
      else workbench.open(id);
      await nextTick();
      if (restore && document.activeElement === document.body) focusEditor();
    },
    toggleStatusItem: async (id) => {
      statusVisibility.hidden = statusVisibility.hidden.includes(id)
        ? statusVisibility.hidden.filter((hidden) => hidden !== id) : [...statusVisibility.hidden, id];
      await nextTick();
      if (document.activeElement === document.body) document.querySelector<HTMLElement>("footer.statusbar")?.focus();
    },
    setActivityBarPosition,
    resetLayout,
  });
});
const shellMenuLabel = computed(() => {
  const context = shellMenuContext.value;
  if (context?.area === "titlebar") return "Title Bar actions";
  if (context?.area === "statusbar") return "Status Bar actions";
  if (context?.area === "view" && viewRegions.value.get(context.panelId) !== "left") return "View actions";
  return "Primary Side Bar actions";
});
const layoutControls = computed(() => {
  const primaryVisible = visibleRegions.value.has("left");
  const secondaryVisible = visibleRegions.value.has("right");
  const bottomVisible = visibleRegions.value.has("below");
  const primary = {
    id: "primary",
    label: "Toggle primary sidebar",
    title: workbenchShortcuts.toggleSidebar.formatted.value
      ? `Toggle primary sidebar (${workbenchShortcuts.toggleSidebar.formatted.value})`
      : "Toggle primary sidebar",
    shortcut: workbenchShortcuts.toggleSidebar.ariaKeyshortcuts.value || undefined,
    active: primaryVisible,
    icon:
      sidebarLocation.value === "left"
        ? primaryVisible
          ? "i-codicon-layout-sidebar-left"
          : "i-codicon-layout-sidebar-left-off"
        : primaryVisible
          ? "i-codicon-layout-sidebar-right"
          : "i-codicon-layout-sidebar-right-off",
    run: () => togglePart("left"),
  };
  const bottom = {
    id: "bottom",
    label: "Toggle bottom panel",
    title: workbenchShortcuts.toggleBottomPanel.formatted.value
      ? `Toggle bottom panel (${workbenchShortcuts.toggleBottomPanel.formatted.value})`
      : "Toggle bottom panel",
    shortcut: workbenchShortcuts.toggleBottomPanel.ariaKeyshortcuts.value || undefined,
    active: bottomVisible,
    icon: bottomVisible ? "i-codicon-layout-panel" : "i-codicon-layout-panel-off",
    run: () => togglePart("below"),
  };
  const secondary = {
    id: "secondary",
    label: "Toggle workspace panel",
    title: "Toggle workspace panel",
    shortcut: undefined,
    active: secondaryVisible,
    icon:
      sidebarLocation.value === "left"
        ? secondaryVisible
          ? "i-codicon-layout-sidebar-right"
          : "i-codicon-layout-sidebar-right-off"
        : secondaryVisible
          ? "i-codicon-layout-sidebar-left"
          : "i-codicon-layout-sidebar-left-off",
    run: () => togglePart("right"),
  };
  return sidebarLocation.value === "left"
    ? [primary, bottom, secondary]
    : [secondary, bottom, primary];
});

function openCommandPalette(event: MouseEvent) {
  if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus({ preventScroll: true });
  quickAccess.show(">");
}

function openSettings(anchor = document.activeElement, category: SettingsCategory = "all") {
  settingsSearch.value = "";
  settingsCategory.value = category;
  if (settingsOpen.value) return;
  settingsMovingToEditor = false;
  settingsReturnFocus = anchor instanceof HTMLElement ? anchor : undefined;
  settingsOpen.value = true;
}

watch(
  () => settings.request.value,
  (request) => {
    if (!request) return;
    openSettings(document.activeElement, request.category ?? "all");
  },
);

function focusSettings(event: Event) {
  if (!(event.currentTarget instanceof HTMLElement)) return;
  event.preventDefault();
  settingsDialog = event.currentTarget;
  if (settingsPanel.value) settingsPanel.value.focus();
  else settingsDialog.focus();
}

watch(
  settingsPanel,
  (panel) => {
    if (!panel) settingsDialog = undefined;
    else if (document.activeElement === settingsDialog) panel.focus();
  },
  { flush: "post" },
);

function openSettingsInEditor() {
  settingsMovingToEditor = true;
  workbench.open("settings");
}

async function openKeybindingsInEditor() {
  settingsOpen.value = false;
  workbench.open("keybindings");
  await nextTick();
  keybindingsEditorRef.value?.focusSearch?.();
}

async function restoreSettingsFocus(event: Event) {
  settingsDialog = undefined;
  const target = settingsReturnFocus?.isConnected ? settingsReturnFocus : manageMenu.value;
  settingsReturnFocus = undefined;
  if (settingsMovingToEditor) {
    settingsMovingToEditor = false;
    event.preventDefault();
    await nextTick();
    if (settingsEditorPanel.value) settingsEditorPanel.value.focusSearch();
    else target?.focus();
    return;
  }
  if (target) {
    event.preventDefault();
    target.focus();
  }
}

const coreCommands: WorkbenchAction[] = [
  {
    id: "new-conversation",
    title: "New conversation",
    icon: "i-codicon-add",
    shortcut: shellShortcuts.newConversation,
    run: newConversation,
  },
  {
    id: "show-conversations",
    title: "Show Conversations",
    icon: "i-codicon-comment-discussion",
    run: () => workbench.open("sessions"),
  },
  {
    id: "show-files",
    title: "Show Files",
    icon: "i-codicon-files",
    run: () => workbench.open("files"),
  },
  {
    id: "open-settings",
    title: "Open Settings",
    icon: "i-codicon-settings-gear",
    shortcut: workbenchShortcuts.openSettings,
    run: openSettings,
  },
  {
    id: "open-keybindings",
    title: "Preferences: Open Keyboard Shortcuts",
    icon: "i-codicon-keyboard",
    shortcut: workbenchShortcuts.openKeybindings,
    run: () => void openKeybindingsInEditor(),
  },
  {
    id: "toggle-primary-sidebar",
    title: "Layout: Toggle primary sidebar",
    icon: "i-codicon-layout-sidebar-left",
    shortcut: workbenchShortcuts.toggleSidebar,
    run: () => togglePart("left"),
  },
  {
    id: "move-primary-sidebar",
    title: "Layout: Move primary sidebar",
    icon: "i-codicon-layout-sidebar-right",
    run: () => workbench.toggleSidebarPosition(),
  },
  {
    id: "toggle-bottom-panel",
    title: "Layout: Toggle Terminal",
    icon: "i-codicon-layout-panel",
    shortcut: workbenchShortcuts.toggleBottomPanel,
    run: () => togglePart("below"),
  },
  {
    id: "toggle-secondary-sidebar",
    title: "Layout: Toggle workspace panel",
    icon: "i-codicon-layout-sidebar-right",
    run: () => togglePart("right"),
  },
];
const commands = computed<WorkbenchAction[]>(() => [
  ...coreCommands,
  ...commandsService.commands.value.flatMap((command) => {
    const { id, meta } = command;
    return meta?.title
      ? [
          {
            id,
            title: meta.category ? `${meta.category}: ${meta.title}` : meta.title,
            icon: meta.icon ?? "i-codicon-symbol-event",
            shortcut: meta.shortcut,
            run: () => void commandsService.execute(command),
          },
        ]
      : [];
  }),
  ...(quickAccessService?.items.value ?? []),
]);

const settingsActions = {
  onOpenPanel: (id: string) => {
    settingsOpen.value = false;
    workbench.open(id);
  },
  onReset: () => resetLayout(),
  onSidebarSide: (side: "left" | "right") => workbench.setSidebarPosition(side),
};
const settingsComponent = () =>
  h(SettingsPanel, {
    ...settingsActions,
    ref: settingsEditorPanel,
    category: settingsCategory.value,
    search: settingsSearch.value,
    "onUpdate:search": (value: string) => {
      settingsSearch.value = value;
    },
    "onUpdate:category": (value: SettingsCategory) => {
      settingsCategory.value = value;
    },
  });

workbench.use({
  id: "harness.settings",
  panels: [
    {
      id: "settings",
      title: "Settings",
      icon: "i-codicon-settings-gear",
      component: settingsComponent,
      location: "within",
      presentation: "editor",
    },
    {
      id: "keybindings",
      title: "Keyboard Shortcuts",
      icon: "i-codicon-keyboard",
      component: () => h(KeybindingsEditor, { ref: keybindingsEditorRef, shortcuts: keybindingsEditorShortcuts }),
      location: "within",
      presentation: "editor",
    },
  ],
});

const tabs = rootScope.get(UiTabsService);
const files = rootScope.get(UiEditorService);
let lastEditorPanel = "";
const quickAccess = useQuickAccess(
  palette, commands, files, tabs, workspaceService, workbench, () => lastEditorPanel,
);
const paletteQuery = quickAccess.query;
commandsService.useCommand("harness.quickOpen", (query = "") => quickAccess.show(query));

tabs.useRenderer({
  descriptor: FileEditorTabDescriptor,
  component: FileEditorView,
  icon: (descriptor) => {
    const path = files.getDocumentById(descriptor.documentId)?.path;
    return (path && workbench.getFileIconClass(path)) || "i-codicon-file-code";
  },
  location: "within",
});
tabs.useRenderer({
  descriptor: DiffEditorTabDescriptor,
  component: DiffEditorView,
  icon: "i-codicon-diff",
  location: "within",
});

function syncEditorState() {
  activePanel.value = dock?.activePanel?.id ?? "";
  if (activePanel.value) lastEditorPanel = activePanel.value;
}

function partElement(part: ViewPartId) {
  return dockContainer.value?.querySelector<HTMLElement>(`[data-workbench-part="${part}"]`);
}

function rememberEditorFocus(event: FocusEvent) {
  const target = event.target;
  if (!(target instanceof HTMLElement) || !target.closest(".dv-content-container")) return;
  const group = dock?.groups.find((group) => group.element.contains(target));
  if (group?.activePanel) lastEditorFocus = target;
}

function focusEditor() {
  const groups = dock?.groups.filter((group) => group.api.isVisible && group.activePanel) ?? [];
  const visible = (element: HTMLElement) =>
    element.isConnected && element.getClientRects().length > 0 && !element.closest("[inert]") &&
    !element.matches(':disabled, [aria-disabled="true"]');
  const previous = lastEditorFocus && visible(lastEditorFocus) ? lastEditorFocus : undefined;
  const group = groups.find((group) => previous && group.element.contains(previous)) ?? groups[0];
  if (!group) {
    dockContainer.value?.querySelector<HTMLElement>(".editor-part .watermark button")?.focus();
    return;
  }
  const content = group.element.querySelector<HTMLElement>(".dv-content-container");
  const input = [
    ...(content?.querySelectorAll<HTMLElement>(
      'textarea, input:not([type="hidden"]), [contenteditable="true"]',
    ) ?? []),
  ].find(visible);
  const action = [
    ...(content?.querySelectorAll<HTMLElement>('button, select, a[href], [tabindex]:not([tabindex="-1"])') ?? []),
  ].find(visible);
  group.activePanel?.api.setActive();
  (previous ?? input ?? action ?? content)?.focus();
}

function regionContainsFocus(region: ViewPartId, target = document.activeElement) {
  return Boolean(target && partElement(region)?.contains(target));
}

const defaultViews: Record<ViewPartId, readonly string[]> = {
  left: ["sessions"],
  right: ["files", "changes"],
  below: ["terminal"],
};

function togglePart(part: ViewPartId) {
  if (visibleRegions.value.has(part)) {
    const restore = regionContainsFocus(part);
    workbench.hidePart(part);
    if (restore) void nextTick(focusEditor);
  } else if (hasViews(part)) {
    workbench.showPart(part);
  } else {
    openDefaultViews(part);
  }
}

function openDefaultViews(part: ViewPartId) {
  defaultViews[part].forEach((id) => workbench.open(id));
  workbench.open(defaultViews[part][0]!);
}

watch(
  () => workspaceService.activeWorkspaceId.value,
  () => {
    if (!workbench.parts.right.views.length) {
      openDefaultViews("right");
    }
  },
  { immediate: true },
);

function focusPart(part: ViewPartId) {
  const element = partElement(part);
  const target = [...(element?.querySelectorAll<HTMLElement>(
    '.workbench-view-content :is([role="tree"], input:not([type="hidden"]), textarea, select, button, a[href], [tabindex="0"], [contenteditable="true"])',
  ) ?? [])].find((item) =>
    item.getClientRects().length && !item.closest("[inert]") &&
    !item.matches(':disabled, [aria-disabled="true"]'),
  );
  (target ?? element)?.focus();
}

async function activateView(id: string, keyboard = false, toggle = true) {
  if (toggle && visibleRegions.value.has("left") && workbench.parts.left.active === id) togglePart("left");
  else {
    workbench.open(id);
    if (keyboard) {
      await nextTick();
      layout.value?.refresh();
      const part = viewRegions.value.get(id);
      if (part && visibleRegions.value.has(part)) focusPart(part);
    }
  }
}

function hasViews(part: ViewPartId) {
  return workbench.parts[part].views.some((id) => viewRegions.value.get(id) === part);
}

function newConversation() {
  launcher.openDraft();
}

function resetLayout(showMessage = true) {
  if (!dock) return;
  workbench.resetParts();
  dock.clear();
  workbench.open(PRIMARY_PANEL_ID);
  openDefaultViews("left");
  openDefaultViews("right");
  attachLayout();
  if (showMessage) notifications.success("Default layout restored");
}

function captureLayout(persist: boolean) {
  if (!layout.value) return;
  try {
    const serialized = JSON.stringify(layout.value.serialize());
    if (serialized === lastLocalLayout) return;
    if (persist) localStorage.setItem(layoutKey, serialized);
    lastLocalLayout = serialized;
  } catch {
    notifications.error("Layout could not be saved in this browser");
  }
}

const saveLayout = useDebounceFn(() => captureLayout(true), 250);
function flushLayout() {
  saveLayout.cancel();
  captureLayout(true);
}
useEventListener(window, "pagehide", flushLayout);

function attachLayout(saved?: SavedWorkbenchLayout) {
  if (!grid || !dock || !dockContainer.value) return;
  layout.value?.dispose();
  layout.value = createWorkbenchLayout({
    grid,
    editor: dock,
    container: dockContainer.value,
    workbench,
    tabs,
    hasViews,
    onChange: () => {
      syncEditorState();
      saveLayout();
    },
    onFocusHidden: (part) =>
      void nextTick(() => {
        if (!part) return focusEditor();
        focusPart(part);
      }),
    saved,
  });
}

function onGridReady(event: GridviewReadyEvent) {
  grid = event.api;
  buildWorkbenchGrid(grid, (slot, element) => {
    layoutSlots[slot] = element;
  });
}

function onEditorReady(event: DockviewReadyEvent) {
  dock = event.api;
  workbench.attach(dock);
  let saved: SavedWorkbenchLayout | undefined;
  try {
    saved = JSON.parse(localStorage.getItem(layoutKey) ?? "null") ?? undefined;
    const known = new Set(workbench.panels().map((panel) => panel.id));
    if (saved?.editor && Object.keys(saved.editor.panels).every((id) => known.has(id))) {
      dock.fromJSON(saved.editor);
    }
  } catch {
    saved = undefined;
  }
  if (!saved) resetLayout(false);
  else {
    dock.getPanel("chat")?.api.close();
    if (!dock.getPanel(PRIMARY_PANEL_ID)) workbench.open(PRIMARY_PANEL_ID);
    attachLayout(saved);
  }
  syncEditorState();
  captureLayout(false);
  disposables = [
    dock.onDidLayoutChange(() => {
      syncEditorState();
      saveLayout();
    }),
    dock.onWillShowOverlay(preventSelfSplit),
    dock.onWillDrop(preventSelfSplit),
    dock.onWillDragPanel((event) => {
      draggingSource = { panelId: event.panel.id, groupId: event.panel.group?.id };
    }),
    dock.onWillDragGroup((event) => {
      draggingSource = { groupId: event.group.id };
    }),
    dock.onDidActivePanelChange(() => {
      syncEditorState();
    }),
  ];
}

function preventSelfSplit(event: DockviewWillDropEvent | DockviewWillShowOverlayLocationEvent) {
  const rawTransfer = event.getData();
  const transfer = rawTransfer?.panelId || rawTransfer?.groupId ? rawTransfer : draggingSource;
  if (!transfer) return;
  const sourceGroup = transfer.panelId
    ? dock?.getPanel(transfer.panelId)?.group
    : transfer.groupId
      ? dock?.getGroup(transfer.groupId)
      : undefined;
  const singlePanel = transfer.panelId && sourceGroup && sourceGroup.panels.length <= 1;
  const target = transfer.panelId ? sourceGroup?.id : transfer.groupId;
  if ((singlePanel || !transfer.panelId) && (!event.group || event.group.id === target)) {
    event.preventDefault();
  }
}

async function setActivityBarPosition(value: typeof activityBarLocation.value) {
  if (activityBarLocation.value === value) return;
  activityBarLocation.value = value;
  await nextTick();
  const bar = defaultActivityBar.value ?? (visibleRegions.value.has("left") ? dockedActivityBars.value?.[0] : undefined);
  (bar ?? manageMenu.value)?.focus();
}

function isMenuEvent(event: MouseEvent | KeyboardEvent) {
  return !event.defaultPrevented && (!(event instanceof KeyboardEvent) ||
    (!event.isComposing && event.keyCode !== 229 &&
      (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))));
}

function rememberMenuPointerFocus() {
  const focused = document.activeElement;
  if (focused instanceof HTMLElement && focused.closest(".harness-menu")) return;
  menuPointerFocus = focused instanceof HTMLElement && focused !== document.body ? focused : undefined;
}

async function openShellMenu(context: WorkbenchMenuTarget, event: MouseEvent | KeyboardEvent) {
  if (!isMenuEvent(event) || !(event.target instanceof HTMLElement)) return;
  shellMenuContext.value = context;
  if (!shellMenuGroups.value.length) return;
  event.preventDefault();
  event.stopPropagation();
  const anchor = event instanceof MouseEvent ? event : event.target;
  const focused = document.activeElement;
  const target = focused instanceof HTMLElement && focused !== document.body ? focused : undefined;
  const returnFocus = event instanceof MouseEvent && (!target || target.closest(".harness-menu"))
    ? menuPointerFocus : target;
  await nextTick();
  shellMenu.value?.show(anchor, returnFocus);
}

function openSidebarContextMenu(event: MouseEvent | KeyboardEvent) {
  void openShellMenu({ area: "activityBar" }, event);
}

function openSecondaryContextMenu(event: MouseEvent | KeyboardEvent) {
  const panelId = workbench.parts.right.active;
  if (panelId) void openShellMenu({ area: "view", panelId }, event);
}

function navigateStatusBar(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
    event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  const bar = event.currentTarget;
  if (!(bar instanceof HTMLElement)) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    if (document.activeElement === bar) focusEditor();
    else bar.focus({ preventScroll: true });
    return;
  }
  if (event.target instanceof Element &&
    event.target.closest('input, textarea, select, [contenteditable="true"], [role="textbox"], [role="combobox"], [role="slider"], [role="spinbutton"]')) return;
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  const items = [...bar.querySelectorAll<HTMLElement>('button:not(:disabled), [tabindex="0"]')]
    .filter((item) => item.getClientRects().length && !item.closest("[inert]") &&
      !item.matches(':disabled, [aria-disabled="true"]'));
  if (!items.length) return;
  const index = items.findIndex((item) => item.contains(document.activeElement));
  const forward = event.key === "ArrowRight";
  const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
    : index < 0 ? (forward ? 0 : items.length - 1)
    : (index + (forward ? 1 : -1) + items.length) % items.length;
  event.preventDefault();
  event.stopPropagation();
  items[next]?.focus();
}

const tabContext = shallowRef<TabMenuContext>();
const tabMenu = ref<InstanceType<typeof ContextMenu>>();
const tabMenuGroups = computed(() => {
  const context = tabContext.value;
  void tabs.groups.value;
  if (!context || !dock?.getPanel(context.tabId)) return [];
  return tabs.menu.resolve(context);
});

async function onDockContextMenu(event: MouseEvent | KeyboardEvent) {
  if (!isMenuEvent(event)) return;
  const target = event.target as HTMLElement | null;
  const header = target?.closest(".dv-tabs-and-actions-container");
  if (!header) return;
  const tabElement = target?.closest<HTMLElement>(".dv-tab");
  const group = dock?.groups.find((group) => group.element.contains(header));
  const tabId = tabElement?.querySelector<HTMLElement>("[data-tab-id]")?.dataset.tabId ?? group?.activePanel?.id;
  if (!tabId) return;
  const anchor = tabElement ?? header.querySelector<HTMLElement>('.dv-tab[aria-selected="true"]');
  if (!anchor) return;
  tabContext.value = { tabId, afterClose: () => {
    void nextTick(() => { if (document.activeElement === document.body) focusEditor(); });
  } };
  if (!tabMenuGroups.value.length) return;
  event.preventDefault();
  event.stopPropagation();
  await nextTick();
  tabMenu.value?.show(event instanceof MouseEvent ? event : anchor, anchor);
}

useEventListener(window, "dragend", () => {
  draggingSource = null;
});

watch(
  theme,
  (value) => {
    document.documentElement.dataset.theme = value;
  },
  { immediate: true },
);

const dockContainer = ref<HTMLElement>();
watch(activityBarLocation, async () => {
  const focused = document.activeElement;
  const primaryBars = [defaultActivityBar.value, ...(dockedActivityBars.value ?? [])];
  const wasInBar = focused instanceof HTMLElement &&
    primaryBars.some((bar) => bar?.$el?.contains(focused));
  const wasManage = focused instanceof HTMLElement && focused.matches(".manage-button");
  const viewId = focused instanceof HTMLElement ? focused.dataset.viewId : undefined;
  await nextTick();
  layout.value?.refresh();
  if (!(wasInBar || wasManage) || document.activeElement !== document.body) return;
  const bar = defaultActivityBar.value ??
    (visibleRegions.value.has("left") ? dockedActivityBars.value?.[0] : undefined);
  if (wasInBar && !wasManage && bar) bar.focus(viewId);
  else manageMenu.value?.focus();
});
let disposeSash: (() => void) | undefined;
onMounted(() => {
  if (dockContainer.value) disposeSash = attachDockSashBehavior(dockContainer.value);
});
onBeforeUnmount(() => {
  flushLayout();
  layout.value?.dispose();
  disposeSash?.();
  disposables.forEach((disposable) => disposable.dispose());
});
</script>

<template>
  <div class="app-shell" @pointerdown.capture="rememberMenuPointerFocus">
    <header class="titlebar" @contextmenu="openShellMenu({ area: 'titlebar' }, $event)"
      @keydown="openShellMenu({ area: 'titlebar' }, $event)">
      <div class="brand">
        <span class="brand-mark" role="img" aria-label="THE HARNESS" />
      </div>
      <button
        type="button"
        class="command-center"
        aria-label="Open command palette"
        :aria-keyshortcuts="workbenchShortcuts.commandPalette.ariaKeyshortcuts.value || undefined"
        @click="openCommandPalette"
      >
        <span class="i-codicon-search" aria-hidden="true" />
        <span class="command-center-label">Search commands</span>
        <kbd v-if="workbenchShortcuts.commandPalette.formatted.value" aria-hidden="true">
          {{ workbenchShortcuts.commandPalette.formatted.value }}
        </kbd>
      </button>
      <div class="titlebar-tools">
        <div class="titlebar-actions" role="group" aria-label="Layout controls">
          <IconButton
            v-for="control in layoutControls"
            :key="control.id"
            :icon="control.icon"
            :label="control.label"
            :title="control.title"
            :aria-keyshortcuts="control.shortcut"
            :aria-pressed="control.active"
            :class="{ 'secondary-sidebar-toggle': control.id === 'secondary' }"
            @click="control.run()"
          />
        </div>
        <RovingFocusGroup v-if="activityBarLocation !== 'default'" class="titlebar-manage">
          <WorkbenchManageMenu
            ref="manageMenu"
            side="bottom"
            @settings="openSettings()"
            @commands="quickAccess.show('>')"
          />
        </RovingFocusGroup>
      </div>
    </header>
    <div class="workbench-body" :class="{ 'sidebar-right': sidebarLocation === 'right' }">
      <WorkbenchActivityBar
        v-if="activityBarLocation === 'default'"
        ref="defaultActivityBar"
        position="default"
        :side="sidebarLocation"
        :views="primaryViews"
        :visible="visiblePanels"
        @activate="activateView"
        @contextmenu="openSidebarContextMenu"
        @keydown="openSidebarContextMenu"
      >
        <span class="spacer" />
        <WorkbenchManageMenu
          ref="manageMenu"
          :side="sidebarLocation === 'left' ? 'right' : 'left'"
          @settings="openSettings()"
          @commands="quickAccess.show('>')"
        />
      </WorkbenchActivityBar>
      <main ref="dockContainer" class="dock-container" @focusin="rememberEditorFocus">
        <GridviewVue
          class="workbench-grid dockview-theme-harness"
          :components="{ slot: WorkbenchLayoutSlot }"
          :orientation="Orientation.HORIZONTAL"
          :proportional-layout="false"
          :disable-auto-resizing="true"
          :hide-borders="true"
          @ready="onGridReady"
        />
        <Teleport v-if="layoutSlots.editor" :to="layoutSlots.editor">
          <div
            class="editor-part"
            :inert="!!layout && !visibleRegions.has('editor')"
            @contextmenu.capture="onDockContextMenu"
            @keydown.capture="onDockContextMenu"
          >
            <DockviewVue
              class="dockview"
              :theme="dockTheme"
              :disable-floating-groups="true"
              @ready="onEditorReady"
              ><template #rightHeaderActions="params"
                ><WorkbenchEditorActions :params="params" /></template
              ><template #defaultTab="params"><WorkbenchTab :params="params" /></template
              ><template #panel-extension="params"><PanelHost :params="params" /></template
            ></DockviewVue
            >
          </div>
        </Teleport>
        <template v-for="part in viewParts" :key="part">
          <Teleport v-if="partSlot(part)" :to="partSlot(part)">
            <WorkbenchViewPart
              :part="part"
              :inert="!visibleRegions.has(part)"
              @menu="(event, panelId) => openShellMenu({ area: 'view', panelId }, event)"
            >
              <template v-if="part === 'left' && activityBarLocation === 'top'" #header>
                <WorkbenchActivityBar
                  ref="dockedActivityBars"
                  position="top"
                  :side="sidebarLocation"
                  :views="primaryViews"
                  :visible="visiblePanels"
                  @activate="(id, keyboard) => activateView(id, keyboard, false)"
                  @contextmenu="openSidebarContextMenu"
                  @keydown="openSidebarContextMenu"
                />
              </template>
              <template v-if="part === 'right'" #header>
                <WorkbenchActivityBar
                  position="top"
                  :side="sidebarLocation === 'left' ? 'right' : 'left'"
                  :views="secondaryViews"
                  :visible="visibleSecondaryPanels"
                  @activate="(id, keyboard) => activateView(id, keyboard, false)"
                  @contextmenu="openSecondaryContextMenu"
                  @keydown="openSecondaryContextMenu"
                />
              </template>
              <template v-if="part === 'left' && activityBarLocation === 'bottom'" #footer>
                <WorkbenchActivityBar
                  ref="dockedActivityBars"
                  position="bottom"
                  :side="sidebarLocation"
                  :views="primaryViews"
                  :visible="visiblePanels"
                  @activate="(id, keyboard) => activateView(id, keyboard, false)"
                  @contextmenu="openSidebarContextMenu"
                  @keydown="openSidebarContextMenu"
                />
              </template>
            </WorkbenchViewPart>
          </Teleport>
        </template>
      </main>
    </div>
    <TooltipProvider :delay-duration="400">
      <footer class="statusbar" tabindex="-1" aria-label="Status Bar"
        @contextmenu="openShellMenu({ area: 'statusbar' }, $event)"
        @keydown="navigateStatusBar($event); openShellMenu({ area: 'statusbar' }, $event)">
        <ConnectionStatus v-if="!statusVisibility.hidden.includes('core:harness-connection')" />
        <WorkbenchStatusItem
          v-for="item in leftStatusItems"
          :key="item.id"
          :item="item"
          :dark="workbench.theme.value === 'dark'"
          @activate="(command) => commandsService.execute(command)"
        />
        <StatusBarSlot />
        <span class="spacer" />
        <WorkbenchStatusItem
          v-for="item in rightStatusItems"
          :key="item.id"
          :item="item"
          :dark="workbench.theme.value === 'dark'"
          @activate="(command) => commandsService.execute(command)"
        />
        <ConversationStatus
          v-if="connection.status.value === 'connected' && !statusVisibility.hidden.includes('core:run-status')"
        />
      </footer>
    </TooltipProvider>
    <CommandPalette
      v-model="palette"
      v-model:query="paletteQuery"
      :commands="quickAccess.items.value"
      :search="quickAccess.search.value"
      :label="quickAccess.label.value"
      :placeholder="quickAccess.placeholder.value"
      :empty-text="quickAccess.emptyText.value"
      :loading="quickAccess.loading.value"
      :hint="quickAccess.hint.value"
      @accept="quickAccess.accept"
    />
    <DialogRoot v-model:open="settingsOpen">
      <DialogPortal>
        <DialogOverlay class="dialog-overlay settings-backdrop" />
        <DialogContent
          class="settings-dialog"
          aria-modal="true"
          @open-auto-focus="focusSettings"
          @close-auto-focus="restoreSettingsFocus"
          @escape-key-down="($event.isComposing || $event.keyCode === 229) && $event.preventDefault()"
        >
          <header class="settings-dialog-titlebar">
            <DialogTitle class="settings-dialog-title">Settings</DialogTitle>
            <div class="settings-dialog-actions">
              <DialogClose as-child>
                <IconButton
                  icon="i-codicon-open-preview"
                  label="Open Settings in Editor"
                  @click="openSettingsInEditor"
                />
              </DialogClose>
              <DialogClose as-child>
                <IconButton icon="i-codicon-close" label="Close Settings" />
              </DialogClose>
            </div>
          </header>
          <DialogDescription class="sr-only"
            >Harness appearance, conversation and layout preferences.</DialogDescription
          >
          <SettingsPanel
            ref="settingsPanel"
            v-bind="settingsActions"
            v-model:category="settingsCategory"
            v-model:search="settingsSearch"
            in-dialog
          />
        </DialogContent>
      </DialogPortal>
    </DialogRoot>
    <QuickInputModal />
    <FilePickerHost />
    <ContextMenu ref="tabMenu" label="Editor tab actions" :groups="tabMenuGroups" />
    <ContextMenu ref="shellMenu" :label="shellMenuLabel" :groups="shellMenuGroups" />
  </div>
</template>

<style scoped>
.command-center,
.titlebar-actions :deep(.icon-button) {
  transition:
    background-color 120ms ease,
    border-color 120ms ease,
    color 120ms ease;
}

.command-center-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.brand {
  display: grid;
  place-items: center;
  flex: 0 0 48px;
  height: 100%;
}

.brand-mark {
  width: 24px;
  height: 18px;
  transform: translateX(-2px);
  display: block;
  flex-shrink: 0;
  background: var(--strong);
  mask: url("./brand-mark.svg") center / contain no-repeat;
}

@media (forced-colors: active) {
  .brand-mark {
    background: CanvasText;
    forced-color-adjust: none;
  }
}

@media (max-width: 600px) {
  .brand {
    flex-basis: 40px;
  }
}

.settings-backdrop {
  background: var(--shadow);
}

.settings-dialog {
  position: fixed;
  top: 50%;
  left: 50%;
  z-index: 1501;
  display: flex;
  flex-direction: column;
  width: min(1280px, 86vw);
  height: min(780px, 78dvh);
  max-height: calc(100dvh - 32px);
  transform: translate(-50%, -50%);
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--raised);
  box-shadow: 0 12px 40px var(--shadow);
}

.settings-dialog:focus {
  outline: none;
}

.settings-dialog-titlebar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 34px;
  padding: 4px 8px 4px 14px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
}

.settings-dialog-title {
  margin: 0;
  color: var(--strong);
  font-size: 13px;
  font-weight: 600;
}

.settings-dialog-actions {
  display: flex;
  gap: 2px;
}

@media (max-width: 640px) {
  .settings-dialog {
    width: calc(100vw - 24px);
    height: calc(100dvh - 32px);
  }
}

.app-shell {
  height: 100dvh;
  display: flex;
  flex-direction: column;
}

.titlebar {
  position: relative;
  height: 35px;
  min-height: 35px;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  padding: 0 12px 0 0;
  user-select: none;
}

.brand-divider,
.toolbar-divider {
  width: 1px;
  height: 15px;
  background: var(--control-border);
  margin: 0 3px;
}

.titlebar-caption {
  font-size: 12px;
  color: var(--muted);
}

.command-center {
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  width: 390px;
  min-width: 0;
  max-width: 36vw;
  height: 24px;
  border: 1px solid var(--control-border);
  border-radius: 4px;
  display: flex;
  align-items: center;
  padding: 0 9px;
  gap: 9px;
  font-size: 12px;
  color: var(--muted);
}

.command-center > span:nth-child(2) {
  flex: 1;
  text-align: left;
}

.command-center:hover {
  background: var(--hover);
  border-color: var(--subtle);
}

.titlebar-tools {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: 8px;
}

.titlebar-actions {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: 5px;
  min-width: 260px;
  justify-content: flex-end;
}

.workbench-body {
  display: flex;
  flex: 1;
  min-height: 0;
}

.workbench-body.sidebar-right {
  flex-direction: row-reverse;
}

.titlebar-manage {
  display: flex;
  align-items: center;
}

.titlebar-manage :deep(.manage-button) {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: 4px;
  font-size: 16px;
  color: var(--muted);
}

.titlebar-manage :deep(.manage-button:hover),
.titlebar-manage :deep(.manage-button[data-state="open"]) {
  color: var(--strong);
  background: var(--hover);
}

.activity-badge {
  position: absolute;
  right: 6px;
  bottom: 6px;
  border-radius: 10px;
  color: white;
  background: var(--button);
  font-size: 10px;
  min-width: 15px;
  height: 15px;
  line-height: 15px;
}

.dock-container {
  position: relative;
  min-width: 0;
  flex: 1;
  height: 100%;
}

.workbench-grid,
.editor-part,
:deep(.dockview) {
  width: 100%;
  height: 100%;
}

.workbench-grid :deep(.dv-split-view-container > .dv-view-container > .dv-view:not(.visible)) {
  display: none;
}

.workbench-body:not(.sidebar-right) :deep(.workbench-view-part.left),
.workbench-body.sidebar-right :deep(.workbench-view-part.right) {
  border-right: 1px solid var(--border);
}

.workbench-body:not(.sidebar-right) :deep(.workbench-view-part.right),
.workbench-body.sidebar-right :deep(.workbench-view-part.left) {
  border-left: 1px solid var(--border);
}

.statusbar {
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
  padding: 0 2px 0 0;
  height: 22px;
  min-height: 22px;
  display: flex;
  align-items: center;
  background: var(--surface);
  box-shadow: inset 0 1px var(--border);
  color: var(--muted);
  font-size: 12px;
  line-height: 1;
  gap: 3px;
  user-select: none;
}

.statusbar :deep(.statusbar-item) {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 100%;
  padding: 0 8px;
  border-radius: 0;
  background: var(--status-item-background, transparent);
  color: var(--status-item-foreground, inherit);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.statusbar :deep(button.statusbar-item:hover),
.statusbar :deep(button.statusbar-item[data-state="open"]) {
  background: var(--status-item-hover, color-mix(in srgb, var(--surface), var(--fg) 15%));
  color: var(--status-item-hover-foreground, var(--status-item-foreground, var(--fg)));
}

.statusbar :deep(button.statusbar-item:active) {
  background: var(--status-item-pressed, color-mix(in srgb, var(--surface), var(--fg) 26%));
  color: var(--status-item-foreground, var(--fg));
}

.statusbar :deep(.statusbar-icon) {
  width: 16px;
  height: 16px;
  font-size: 16px;
}

.statusbar :deep(.statusbar-icon-spinning) {
  animation: statusbar-spin 1.5s linear infinite;
}

@keyframes statusbar-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .statusbar :deep(.statusbar-icon-spinning) {
    animation: none;
  }
}

.statusbar :deep(kbd) {
  font-size: 9px;
}

.watermark {
  display: flex;
  align-items: center;
  flex-direction: column;
  justify-content: center;
  width: 100%;
  height: 100%;
  gap: 12px;
  color: var(--muted);
}

.watermark > span {
  font-size: 38px;
  color: var(--accent);
}

.watermark h2 {
  font-weight: 400;
  margin-bottom: 8px;
}

@media (max-width: 900px) {
  .titlebar {
    position: relative;
    gap: 8px;
  }

  .titlebar-actions {
    min-width: 0;
  }

  .titlebar-caption,
  .brand-divider {
    display: none;
  }

  .command-center {
    position: static;
    transform: none;
    flex: 1;
    max-width: none;
  }
}

@media (max-width: 600px) {
  .titlebar {
    position: relative;
    padding: 0 8px 0 0;
  }

  .toolbar-divider {
    display: none;
  }

  .command-center {
    max-width: none;
  }

  .command-center kbd {
    display: none;
  }

  .statusbar :deep(button kbd) {
    display: none;
  }
}
</style>

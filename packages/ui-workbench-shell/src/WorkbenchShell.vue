<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: WorkbenchLayout, ActivityBar, ContextMenu, Menu, Dialog, SidebarTitle, EditorTabs, StatusBar, Sash. Adaptation: Dockview supplies docking; Reka supplies sidebar menu focus and dismissal. Layout control order and state icons follow VS Code 1f8d8b21a2e98baccf533e6f453156b0a323ea84 layoutActions.ts. -->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script lang="ts">
import { Config } from "@harness/config/configuration";
import { z } from "zod";

const StatusBarHiddenField = Config.defineField(
  "harness:ui-workbench:status-bar-hidden",
  z.array(z.string()).default([]),
);
</script>

<script setup lang="ts">
import "./dockview.css";
import {
  computed,
  KeepAlive,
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
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { z } from "zod";
import {
  GridviewVue,
  Orientation,
  type DockviewApi,
  type DockviewReadyEvent,
  type DockviewWillDropEvent,
  type DockviewWillShowOverlayLocationEvent,
  type GridviewApi,
  type GridviewReadyEvent,
  type SerializedDockview,
} from "dockview-vue";
import { ContextMenu, IconButton, type ResolvedMenuGroup } from "@harness/ui-components-base";
import { ScopeProvider, useOptionalService, useScope } from "@harness/ui-di";
import { UiCommandsService } from "@harness/ui-commands";
import { CommandPalette, UiQuickAccessService, type QuickAccessItem } from "@harness/ui-quick-access";
import { UiKeybindingsService } from "@harness/ui-keybindings";
import { KeybindingsEditor, useKeybindingsEditorShortcuts } from "@harness/ui-keybindings/ui";
import { UiNotificationService } from "@harness/ui-notifications";
import { QuickInputModal } from "@harness/ui-quick-input";
import { UiConfigService } from "@harness/config/ui";
import { StatusBarSlot, UiStatusBarService } from "@harness/ui-status-bar";
import { TabWithSeedSync, UiStorageService } from "@harness/ui-storage";
import {
  attachDockSashBehavior,
  TabDescriptor,
  TabsPart,
  UiTabsService,
  type TabInstance,
} from "@harness/ui-tabs";
import { ExtensibleVariants, type SerializedVariant } from "@harness/variants";
import { UiThemeService } from "@harness/ui-theme";
import { ActivityBar, type ActivityBarLocation } from "@harness/ui-components-view";
import { BottomPanelPart, UiPanelService } from "@harness/ui-panel";
import { PrimarySidebarPart, UiPrimarySidebarService } from "@harness/ui-primary-sidebar";
import { SecondarySidebarPart, UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import {
  SettingsPanel,
  UiSettingsService,
  type SettingsCategory,
} from "@harness/ui-settings";
import { FilePickerHost } from "@harness/ui-file-picker";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";

import { useQuickAccess } from "./quickAccess.ts";
import WorkbenchLayoutSlot from "./WorkbenchLayoutSlot.vue";
import {
  buildWorkbenchGrid,
  createWorkbenchLayout,
  slotOf,
  type LayoutSlot,
  type SavedWorkbenchLayout,
  type ViewPartId,
} from "./workbenchLayout.ts";
import WorkbenchManageMenu from "./WorkbenchManageMenu.vue";
import {
  createActivityBarPositionMenu,
  createManageMenu,
  createPrimarySidebarMenu,
  createTitlebarMenu,
  createViewPartMenu,
} from "./menus.ts";
import WorkbenchStatusItem from "./WorkbenchStatusItem.vue";
import LayoutSettingsSection from "./LayoutSettingsSection.vue";

const rootScope = useScope();

const primarySidebar = rootScope.get(UiPrimarySidebarService);
const secondarySidebar = rootScope.get(UiSecondarySidebarService);
const bottomPanel = rootScope.get(UiPanelService);
const settings = rootScope.get(UiSettingsService);
const commandsService = rootScope.get(UiCommandsService);
const quickAccessService = useOptionalService(UiQuickAccessService);
const keybindings = rootScope.get(UiKeybindingsService);
const keybindingsEditorShortcuts = useKeybindingsEditorShortcuts(keybindings);
const statusBar = rootScope.get(UiStatusBarService);
const tabs = rootScope.get(UiTabsService);
const isExclusiveTab = computed(() => Boolean(tabs.activeTab.value?.exclusive));
const workspaceService = useOptionalService(UiWorkspaceManagerService);
const activeWorkspaceScope = computed(() => {
  const current = workspaceService?.currentWorkspace.value;
  return current ? workspaceService!.scope(current.id) : rootScope;
});
const activeSecondarySidebar = computed(() =>
  activeWorkspaceScope.value === rootScope
    ? secondarySidebar
    : (activeWorkspaceScope.value.getOptional(UiSecondarySidebarService) ?? secondarySidebar),
);
const notifications = rootScope.get(UiNotificationService);
const storage = rootScope.get(UiStorageService);

const theme = rootScope.get(UiThemeService).theme;
const primarySide = primarySidebar.side;
const secondarySide = secondarySidebar.side;
const activityBarLocation = primarySidebar.activityBarLocation;
const secondaryActivityBarLocation = secondarySidebar.activityBarLocation;

settings.use({
  id: "layout",
  label: "Layout",
  component: LayoutSettingsSection,
});

keybindings.use(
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
  },
  { category: "Workbench" },
);

const workbenchShortcuts = keybindings.use(
  "workbench",
  {
    openSettings: { label: "Open Settings", key: "mod+,", run: () => openSettings() },
    commandPalette: { label: "Open Command Center", key: "F1", run: () => quickAccess.show(">") },
    openKeybindings: { label: "Open Keyboard Shortcuts", key: "mod+k mod+s", run: () => openKeybindings() },
    toggleSidebar: { label: "Toggle Primary Sidebar", key: "mod+b", run: () => togglePart("left") },
    toggleBottomPanel: { label: "Toggle Bottom Panel", key: "mod+`", run: () => togglePart("below") },
  },
  { category: "Workbench" },
);

keybindings.use({
  key: "Escape",
  when: () => !palette.value && !settingsOpen.value && !keybindingsOpen.value,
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
const keybindingsOpen = ref(false);
const keybindingsEditorRef = ref<InstanceType<typeof KeybindingsEditor>>();
let settingsDialog: HTMLElement | undefined;
let settingsReturnFocus: HTMLElement | undefined;
let keybindingsDialog: HTMLElement | undefined;
let keybindingsReturnFocus: HTMLElement | undefined;
const activePanel = ref("chat");
const primaryViews = computed(() => primarySidebar.panels());
const primaryViewIds = computed(() => {
  const active = primarySidebar.active.value;
  if (!active) return [];
  return primaryViews.value
    .filter((entry) => entry.id === active)
    .map((entry) => entry.id);
});
const secondaryViews = computed(() => activeSecondarySidebar.value.panels());
const secondaryViewIds = computed(() => {
  const available = new Set(secondaryViews.value.map((view) => view.id));
  return activeSecondarySidebar.value.views.value.filter((id) => available.has(id));
});
const bottomPanels = computed(() => bottomPanel.panels());
const bottomViewIds = computed(() => {
  const available = new Set(bottomPanels.value.map((view) => view.id));
  return bottomPanel.views.value.filter((id) => available.has(id));
});
const viewRegions = computed(
  () =>
    new Map<string, ViewPartId>([
      ...primaryViews.value.map((entry) => [entry.id, "left"] as const),
      ...secondaryViews.value.map((panel) => [panel.id, "right"] as const),
      ...bottomPanels.value.map((panel) => [panel.id, "below"] as const),
    ]),
);
const sideActivityBar = useTemplateRef<InstanceType<typeof ActivityBar>>("sideActivityBar");
const primarySidebarPart =
  useTemplateRef<InstanceType<typeof PrimarySidebarPart>>("primarySidebarPart");
const secondarySideActivityBar =
  useTemplateRef<InstanceType<typeof ActivityBar>>("secondarySideActivityBar");
const secondarySidebarPart =
  useTemplateRef<InstanceType<typeof SecondarySidebarPart>>("secondarySidebarPart");
const manageMenu = useTemplateRef<InstanceType<typeof WorkbenchManageMenu>>("manageMenu");
const layout = shallowRef<ReturnType<typeof createWorkbenchLayout>>();
const visibleRegions = computed<ReadonlySet<ViewPartId | "editor">>(
  () => layout.value?.shown.value ?? new Set(),
);
const visiblePanels = computed(() => {
  const ids: string[] = [];
  if (visibleRegions.value.has("left")) ids.push(...primaryViewIds.value);
  if (visibleRegions.value.has("right")) ids.push(...secondaryViewIds.value);
  if (visibleRegions.value.has("below")) ids.push(...bottomViewIds.value);
  return new Set(ids);
});
const visibleSecondaryPanels = computed(
  () =>
    new Set(
      visibleRegions.value.has("right") && activeSecondarySidebar.value.active.value
        ? [activeSecondarySidebar.value.active.value]
        : [],
    ),
);
function partSlot(part: ViewPartId) {
  return layoutSlots[slotOf(part, part === "right" ? secondarySide.value : primarySide.value)];
}
const layoutSlots = shallowReactive<Partial<Record<LayoutSlot, HTMLElement>>>({});
let grid: GridviewApi | undefined;
let dock: DockviewApi | undefined;
let detachDock: (() => void) | undefined;
let lastLocalShellLayout: string | undefined;
let lastLocalEditorLayout: string | undefined;
let layoutDirty = false;
let currentLayoutWorkspaceId: WorkspaceId | undefined;
let switchingWorkspace = false;
let lastEditorFocus: HTMLElement | undefined;
let draggingSource: { panelId?: string; groupId?: string } | null = null;
let disposables: { dispose(): void }[] = [];
const activityBarPositionMenu = createActivityBarPositionMenu(primarySidebar);
const secondaryActivityBarPositionMenu = createActivityBarPositionMenu(secondarySidebar);
const titlebarMenu = createTitlebarMenu(activityBarPositionMenu);
const primarySidebarMenu = createPrimarySidebarMenu(
  primarySidebar,
  activityBarPositionMenu,
  workbenchShortcuts.toggleSidebar,
);
const viewPartMenu = createViewPartMenu(secondarySidebar, secondaryActivityBarPositionMenu);
const manageMenuModel = createManageMenu(workbenchShortcuts);
const manageMenuGroups = computed(() =>
  manageMenuModel.resolve({
    openSettings: () => openSettings(),
    openKeybindings: () => openKeybindings(),
    openCommands: () => quickAccess.show(">"),
    exclusiveSections: settings.sections.value.filter((section) => section.display === "exclusive"),
    openSettingsSection: (id) => settings.open(id),
  }),
);
const shellMenu = ref<InstanceType<typeof ContextMenu>>();
let menuPointerFocus: HTMLElement | undefined;
const activeContextMenu = shallowRef<{
  readonly label: string;
  readonly resolve: () => readonly ResolvedMenuGroup[];
}>();
const uiConfig = useOptionalService(UiConfigService);
const statusHidden = uiConfig ? uiConfig.use(StatusBarHiddenField) : ref<string[]>([]);
const leftStatusItems = computed(() => statusBar.leftItems.value.filter((item) => !statusHidden.value.includes(item.id)));
const rightStatusItems = computed(() => statusBar.rightItems.value.filter((item) => !statusHidden.value.includes(item.id)).toReversed());

watch([leftStatusItems, rightStatusItems], async () => {
  const focused = document.activeElement;
  if (!(focused instanceof HTMLElement) || !focused.matches("[data-status-id]")) return;
  const id = focused.dataset.statusId!;
  await nextTick();
  if (document.activeElement !== document.body) return;
  document.querySelector<HTMLElement>(`footer.statusbar [data-status-id="${CSS.escape(id)}"]`)?.focus();
});

async function activateStatus(command: string) {
  try {
    await commandsService.execute(command);
  } catch (error) {
    notifications.error(error instanceof Error ? error.message : "Status action failed");
  }
}
const shellMenuGroups = computed(() => activeContextMenu.value?.resolve() ?? []);
const shellMenuLabel = computed(() => activeContextMenu.value?.label ?? "");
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
      primarySide.value === "left"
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
      secondarySide.value === "left"
        ? secondaryVisible
          ? "i-codicon-layout-sidebar-left"
          : "i-codicon-layout-sidebar-left-off"
        : secondaryVisible
          ? "i-codicon-layout-sidebar-right"
          : "i-codicon-layout-sidebar-right-off",
    run: () => togglePart("right"),
  };
  if (isExclusiveTab.value) {
    return [primary];
  }
  return [
    ...(primarySide.value === "left" ? [primary] : []),
    ...(secondarySide.value === "left" ? [secondary] : []),
    bottom,
    ...(secondarySide.value === "right" ? [secondary] : []),
    ...(primarySide.value === "right" ? [primary] : []),
  ];
});

function openCommandPalette(event: MouseEvent) {
  if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus({ preventScroll: true });
  quickAccess.show(">");
}

function openSettings(anchor = document.activeElement, category: SettingsCategory = "all") {
  keybindingsOpen.value = false;
  settingsSearch.value = "";
  settingsCategory.value = category;
  if (settingsOpen.value) return;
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

function restoreSettingsFocus(event: Event) {
  settingsDialog = undefined;
  const target = settingsReturnFocus?.isConnected ? settingsReturnFocus : manageMenu.value;
  settingsReturnFocus = undefined;
  if (target) {
    event.preventDefault();
    target.focus();
  }
}

function openKeybindings(anchor = document.activeElement) {
  settingsOpen.value = false;
  if (keybindingsOpen.value) {
    keybindingsEditorRef.value?.focusSearch();
    return;
  }
  keybindingsReturnFocus = anchor instanceof HTMLElement ? anchor : undefined;
  keybindingsOpen.value = true;
}

function focusKeybindings(event: Event) {
  if (!(event.currentTarget instanceof HTMLElement)) return;
  event.preventDefault();
  keybindingsDialog = event.currentTarget;
  if (keybindingsEditorRef.value) keybindingsEditorRef.value.focusSearch();
  else keybindingsDialog.focus();
}

watch(
  keybindingsEditorRef,
  (editor) => {
    if (!editor) keybindingsDialog = undefined;
    else if (document.activeElement === keybindingsDialog) editor.focusSearch();
  },
  { flush: "post" },
);

function restoreKeybindingsFocus(event: Event) {
  keybindingsDialog = undefined;
  const target = keybindingsReturnFocus?.isConnected ? keybindingsReturnFocus : manageMenu.value;
  keybindingsReturnFocus = undefined;
  if (target) {
    event.preventDefault();
    target.focus();
  }
}

const coreCommands: QuickAccessItem[] = [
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
    run: () => openKeybindings(),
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
    run: () => {
      primarySidebar.side.value =
        primarySidebar.side.value === "left" ? "right" : "left";
    },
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
const commands = computed<QuickAccessItem[]>(() => [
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
    openView(id);
  },
  onReset: () => resetLayout(),
};

const quickAccess = useQuickAccess(palette, commands, quickAccessService);
const paletteQuery = quickAccess.query;
commandsService.useCommand("harness.quickOpen", (query = "") => quickAccess.show(query));

function syncEditorState() {
  activePanel.value = dock?.activePanel?.id ?? "";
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
  const visible = (element: HTMLElement) =>
    element.isConnected && element.getClientRects().length > 0 && !element.closest("[inert]") &&
    !element.matches(':disabled, [aria-disabled="true"]');
  if (isExclusiveTab.value) {
    const host = dockContainer.value?.querySelector<HTMLElement>(".exclusive-tab-host");
    const target = [
      ...(host?.querySelectorAll<HTMLElement>(
        'textarea, input:not([type="hidden"]), [contenteditable="true"], button, select, a[href], [tabindex]:not([tabindex="-1"])',
      ) ?? []),
    ].find(visible);
    (target ?? host)?.focus();
    return;
  }
  const groups = dock?.groups.filter((group) => group.api.isVisible && group.activePanel) ?? [];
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
  right: ["files", "changes", "outline"],
  below: ["terminal"],
};

function regionOf(part: ViewPartId) {
  if (part === "left") return primarySidebar;
  if (part === "right") return activeSecondarySidebar.value;
  return bottomPanel;
}

function openView(id: string) {
  const part = viewRegions.value.get(id);
  if (part) regionOf(part).open(id);
}

function togglePart(part: ViewPartId) {
  if (visibleRegions.value.has(part)) {
    const restore = regionContainsFocus(part);
    regionOf(part).hide();
    if (restore) void nextTick(focusEditor);
  } else if (hasViews(part)) {
    regionOf(part).show();
  } else {
    openDefaultViews(part);
  }
}

function openDefaultViews(part: ViewPartId) {
  const region = regionOf(part);
  defaultViews[part].forEach((id) => region.open(id));
  region.open(defaultViews[part][0]!);
}

const workspaceEditorLayoutFields = {
  tabs: z
    .array(
      z.object({
        input: z.unknown(),
        pinned: z.boolean().optional(),
      }),
    )
    .default([]),
  lastEditor: z.string().optional().default(undefined),
};

function workspaceEditorStore(workspaceId: WorkspaceId) {
  return storage
    .scope("workspace", workspaceId)
    .use("core:ui-workbench:editor-layout", workspaceEditorLayoutFields, new TabWithSeedSync());
}

const restoredWorkspaces = new Set<WorkspaceId>();
const descriptorWorkspaceOwners = new WeakMap<TabDescriptor, WorkspaceId>();
const tabWorkspaceOwners = new WeakMap<TabInstance, WorkspaceId>();

if (workspaceService) {
  tabs.hooks.when.use((descriptor) => {
    const ownerWorkspaceId = workspaceService.activeWorkspaceId.value;
    if (!ownerWorkspaceId) return undefined;
    descriptorWorkspaceOwners.set(descriptor, ownerWorkspaceId);
    return () => workspaceService.activeWorkspaceId.value === ownerWorkspaceId;
  });
}

function syncTabWorkspaceOwners(): void {
  for (const tab of tabs.tabs.values()) {
    const owner = descriptorWorkspaceOwners.get(tab.descriptor);
    if (owner !== undefined) {
      tabWorkspaceOwners.set(tab, owner);
    }
  }
}

function restoreWorkspaceTabs(workspaceId: WorkspaceId): void {
  if (restoredWorkspaces.has(workspaceId)) return;
  restoredWorkspaces.add(workspaceId);
  const wsSaved = workspaceEditorStore(workspaceId);
  for (const entry of wsSaved.tabs) {
    if (!entry || typeof entry !== "object" || !entry.input || typeof entry.input !== "object") continue;
    try {
      const descriptor = ExtensibleVariants.deserialize(entry.input as SerializedVariant);
      if (descriptor instanceof TabDescriptor) {
        descriptor.validate?.();
        descriptorWorkspaceOwners.set(descriptor, workspaceId);
        const tab = tabs.open(descriptor, {
          preserveFocus: true,
          pinned: entry.pinned ?? descriptor.pinned,
          when: () => workspaceService?.activeWorkspaceId.value === workspaceId,
        });
        tabWorkspaceOwners.set(tab, workspaceId);
      }
    } catch {}
  }
  syncTabWorkspaceOwners();
}

watch(
  () => workspaceService?.activeWorkspaceId.value,
  () => {
    if (!secondarySidebar.views.value.length) {
      openDefaultViews("right");
    }
  },
  { immediate: true },
);

function isOnlyPrimaryTabs() {
  return Boolean(
    dock &&
      dock.panels.length > 0 &&
      dock.panels.every((panel) => tabs.get(panel.id)?.primary),
  );
}

watch(
  () => workspaceService?.activeWorkspaceId.value,
  (nextId) => {
    if (!dock || !nextId || nextId === currentLayoutWorkspaceId) return;
    if (layoutDirty) {
      saveLayout.cancel();
      captureLayout(true);
    }
    currentLayoutWorkspaceId = nextId;
    const hadOnlyPrimary = isOnlyPrimaryTabs();
    switchingWorkspace = true;
    void nextTick(() => {
      if (!dock || nextId !== currentLayoutWorkspaceId) {
        switchingWorkspace = false;
        return;
      }
      try {
        restoreWorkspaceTabs(nextId);
        layout.value?.setLastEditor(workspaceEditorStore(nextId).lastEditor);
      } finally {
        switchingWorkspace = false;
      }
      const stillOnlyPrimary = isOnlyPrimaryTabs();
      if (!hadOnlyPrimary || !stillOnlyPrimary) {
        syncEditorState();
        layout.value?.refresh();
        captureLayout(false);
      } else {
        lastLocalEditorLayout = undefined;
      }
    });
  },
  { flush: "sync" },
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
  if (toggle && visibleRegions.value.has("left") && primarySidebar.active.value === id) togglePart("left");
  else if (toggle && visibleRegions.value.has("right") && activeSecondarySidebar.value.active.value === id) togglePart("right");
  else {
    openView(id);
    if (keyboard) {
      await nextTick();
      layout.value?.refresh();
      const part = viewRegions.value.get(id);
      if (part && visibleRegions.value.has(part)) focusPart(part);
    }
  }
}

function hasViews(part: ViewPartId) {
  if (part === "left") return primaryViewIds.value.length > 0;
  if (part === "right") return secondaryViewIds.value.length > 0;
  return bottomViewIds.value.length > 0;
}

function resetLayout(showMessage = true) {
  if (!dock) return;
  primarySidebar.reset();
  secondarySidebar.reset();
  bottomPanel.reset();
  for (const tab of [...tabs.tabs.values()]) {
    if (!tab.primary) tabs.close(tab.tabId);
  }
  const firstPrimary = [...tabs.tabs.values()].find((tab) => tab.primary && !tab.exclusive && tab.visible);
  if (firstPrimary) tabs.reveal(firstPrimary.tabId);
  openDefaultViews("left");
  openDefaultViews("right");
  attachLayout();
  if (showMessage) notifications.success("Default layout restored");
}

function captureLayout(persist: boolean) {
  if (!layout.value || switchingWorkspace) return;
  if (persist) layoutDirty = false;
  try {
    const current = layout.value.serialize();
    const shellSerialized = JSON.stringify({
      widths: current.widths,
      height: current.height,
      preferred: current.preferred,
    });
    if (shellSerialized !== lastLocalShellLayout) {
      if (persist) localStorage.setItem(layoutKey, shellSerialized);
      lastLocalShellLayout = shellSerialized;
    }
    const workspaceId = currentLayoutWorkspaceId;
    if (workspaceId) {
      syncTabWorkspaceOwners();
      const persistedTabs = [...tabs.tabs.values()]
        .filter((tab) => !tab.primary && tabWorkspaceOwners.get(tab) === workspaceId)
        .map((tab) => ({
          input: ExtensibleVariants.serialize(tab.descriptor),
          pinned: tab.pinned,
        }));
      const editorSerialized = JSON.stringify({
        tabs: persistedTabs,
        lastEditor: current.lastEditor,
      });
      if (editorSerialized !== lastLocalEditorLayout) {
        if (persist && (!workspaceService?.synced.value || workspaceService.getWorkspace(workspaceId))) {
          const store = workspaceEditorStore(workspaceId);
          store.tabs = persistedTabs;
          store.lastEditor = current.lastEditor;
        }
        lastLocalEditorLayout = editorSerialized;
      }
    }
  } catch {
    notifications.error("Layout could not be saved in this browser");
  }
}

const saveLayoutDebounced = useDebounceFn(() => captureLayout(true), 250);
const saveLayout = Object.assign(
  () => {
    layoutDirty = true;
    void saveLayoutDebounced();
  },
  { cancel: () => saveLayoutDebounced.cancel() },
);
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
    primarySidebar,
    secondarySidebar,
    bottomPanel,
    tabs,
    wantsPart: (part) =>
      (!isExclusiveTab.value || part === "left") && regionOf(part).visible.value && hasViews(part),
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
  detachDock?.();
  detachDock = tabs.attach(dock);
  currentLayoutWorkspaceId = workspaceService?.activeWorkspaceId.value;
  let shellSaved: SavedWorkbenchLayout | undefined;
  let wsLastEditor: string | undefined;
  try {
    shellSaved = JSON.parse(localStorage.getItem(layoutKey) ?? "null") ?? undefined;
    const wsSaved = currentLayoutWorkspaceId ? workspaceEditorStore(currentLayoutWorkspaceId) : undefined;
    wsLastEditor = wsSaved?.lastEditor;
  } catch {
    shellSaved = undefined;
    wsLastEditor = undefined;
  }
  const saved: SavedWorkbenchLayout | undefined =
    shellSaved || wsLastEditor
      ? { ...shellSaved, lastEditor: wsLastEditor }
      : undefined;
  if (tabs.tabs.size || saved) {
    attachLayout(saved);
  } else {
    resetLayout(false);
  }
  if (currentLayoutWorkspaceId) {
    restoreWorkspaceTabs(currentLayoutWorkspaceId);
  }
  syncEditorState();
  captureLayout(false);
  disposables = [
    {
      dispose: watch(
        () => [...tabs.tabs.values()].map((tab) => tab.descriptor),
        () => {
          if (switchingWorkspace) return;
          saveLayout();
        },
      ),
    },
    dock.onDidLayoutChange(() => {
      if (switchingWorkspace) return;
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

async function setActivityBarPosition(value: ActivityBarLocation) {
  if (activityBarLocation.value === value) return;
  activityBarLocation.value = value;
  await nextTick();
  if (sideActivityBar.value) sideActivityBar.value.focus();
  else if (visibleRegions.value.has("left") && primarySidebarPart.value) primarySidebarPart.value.focusActivityBar();
  else manageMenu.value?.focus();
}

async function setSecondaryActivityBarPosition(value: ActivityBarLocation) {
  if (secondaryActivityBarLocation.value === value) return;
  secondaryActivityBarLocation.value = value;
  await nextTick();
  layout.value?.refresh();
  if (secondarySideActivityBar.value) secondarySideActivityBar.value.focus();
  else if (visibleRegions.value.has("right")) secondarySidebarPart.value?.focusActivityBar();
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

async function openContextMenu(
  label: string,
  resolve: () => readonly ResolvedMenuGroup[],
  event: MouseEvent | KeyboardEvent,
) {
  if (!isMenuEvent(event) || !(event.target instanceof HTMLElement)) return;
  activeContextMenu.value = { label, resolve };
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

function openTitlebarContextMenu(event: MouseEvent | KeyboardEvent) {
  void openContextMenu(
    "Title Bar actions",
    () =>
      titlebarMenu.resolve({
        visibleRegions: visibleRegions.value,
        toggleRegion: togglePart,
        setActivityBarPosition,
        resetLayout,
      }),
    event,
  );
}

function openPrimarySidebarContextMenu(event: MouseEvent | KeyboardEvent) {
  void openContextMenu(
    "Primary Side Bar actions",
    () =>
      primarySidebarMenu.resolve({
        visible: visibleRegions.value.has("left"),
        toggle: () => togglePart("left"),
        setActivityBarPosition,
      }),
    event,
  );
}

function openViewPartContextMenu(region: "right" | "below", event: MouseEvent | KeyboardEvent) {
  void openContextMenu(
    "View actions",
    () =>
      viewPartMenu.resolve({
        region,
        panels: region === "right" ? secondaryViews.value : bottomPanels.value,
        visiblePanels: visiblePanels.value,
        togglePanel: async (id) => {
          const restore = regionContainsFocus(region);
          const service = regionOf(region);
          if (visiblePanels.value.has(id)) service.close(id);
          else service.open(id);
          await nextTick();
          if (restore && document.activeElement === document.body) focusEditor();
        },
        hideRegion: () => togglePart(region),
        ...(region === "right" ? { setActivityBarPosition: setSecondaryActivityBarPosition } : {}),
      }),
    event,
  );
}

function openSecondaryContextMenu(event: MouseEvent | KeyboardEvent) {
  if (activeSecondarySidebar.value.active.value || secondaryActivityBarLocation.value === "side") {
    openViewPartContextMenu("right", event);
  }
}

function openStatusBarContextMenu(event: MouseEvent | KeyboardEvent) {
  void openContextMenu(
    "Status Bar actions",
    () =>
      statusBar.menu.resolve({
        items: [
          ...statusBar.leftItems.value,
          ...statusBar.rightItems.value,
        ],
        hiddenItems: statusHidden.value,
        toggleItem: async (id) => {
          statusHidden.value = statusHidden.value.includes(id)
            ? statusHidden.value.filter((hidden) => hidden !== id)
            : [...statusHidden.value, id];
          await nextTick();
          if (document.activeElement === document.body) {
            document.querySelector<HTMLElement>("footer.statusbar")?.focus();
          }
        },
      }),
    event,
  );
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
  const items = [...bar.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], [tabindex="0"]')]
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

function focusEditorIfBody() {
  void nextTick(() => {
    if (document.activeElement === document.body) focusEditor();
  });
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
  const wasInBar = focused instanceof HTMLElement && (
    Boolean(sideActivityBar.value?.$el?.contains(focused)) ||
    Boolean(primarySidebarPart.value?.containsActivityBar(focused))
  );
  const wasManage = focused instanceof HTMLElement && focused.matches(".manage-button");
  const viewId = focused instanceof HTMLElement ? focused.dataset.viewId : undefined;
  await nextTick();
  layout.value?.refresh();
  if (!(wasInBar || wasManage) || document.activeElement !== document.body) return;
  if (wasInBar && !wasManage) {
    if (sideActivityBar.value) sideActivityBar.value.focus(viewId);
    else if (visibleRegions.value.has("left") && primarySidebarPart.value) primarySidebarPart.value.focusActivityBar(viewId);
    else manageMenu.value?.focus();
  } else {
    manageMenu.value?.focus();
  }
});
watch(secondaryActivityBarLocation, async () => {
  const focused = document.activeElement;
  const wasInBar = focused instanceof HTMLElement && (
    Boolean(secondarySideActivityBar.value?.$el?.contains(focused)) ||
    Boolean(secondarySidebarPart.value?.containsActivityBar(focused))
  );
  const viewId = focused instanceof HTMLElement ? focused.dataset.viewId : undefined;
  await nextTick();
  layout.value?.refresh();
  if (!wasInBar || document.activeElement !== document.body) return;
  if (secondarySideActivityBar.value) secondarySideActivityBar.value.focus(viewId);
  else if (visibleRegions.value.has("right")) secondarySidebarPart.value?.focusActivityBar(viewId);
});
let disposeSash: (() => void) | undefined;
onMounted(() => {
  if (dockContainer.value) disposeSash = attachDockSashBehavior(dockContainer.value);
});
onBeforeUnmount(() => {
  flushLayout();
  detachDock?.();
  layout.value?.dispose();
  disposeSash?.();
  disposables.forEach((disposable) => disposable.dispose());
});
</script>

<template>
  <div class="app-shell" @pointerdown.capture="rememberMenuPointerFocus">
    <header class="titlebar" @contextmenu="openTitlebarContextMenu($event)"
      @keydown="openTitlebarContextMenu($event)">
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
        <RovingFocusGroup v-if="activityBarLocation !== 'side'" class="titlebar-manage">
          <WorkbenchManageMenu
            ref="manageMenu"
            side="bottom"
            :groups="manageMenuGroups"
          />
        </RovingFocusGroup>
      </div>
    </header>
    <div
      class="workbench-body"
      :data-primary-side="primarySide"
      :data-secondary-side="secondarySide"
    >
      <ActivityBar
        v-if="primarySide === 'left' && activityBarLocation === 'side'"
        ref="sideActivityBar"
        position="side"
        side="left"
        :views="primaryViews"
        :visible="visiblePanels"
        @activate="activateView"
        @reorder="(id, targetId, position) => primarySidebar.move(id, targetId, position)"
        @contextmenu="openPrimarySidebarContextMenu"
        @keydown="openPrimarySidebarContextMenu"
      >
        <span class="spacer" />
        <WorkbenchManageMenu
          ref="manageMenu"
          side="right"
          :groups="manageMenuGroups"
        />
      </ActivityBar>
      <ActivityBar
        v-if="!isExclusiveTab && secondarySide === 'left' && secondaryActivityBarLocation === 'side'"
        ref="secondarySideActivityBar"
        position="side"
        side="left"
        :views="secondaryViews"
        :visible="visibleSecondaryPanels"
        @activate="activateView"
        @reorder="(id, targetId, position) => activeSecondarySidebar.move(id, targetId, position)"
        @contextmenu="openSecondaryContextMenu"
        @keydown="openSecondaryContextMenu"
      />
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
          <TabsPart
            :inert="!!layout && !visibleRegions.has('editor')"
            :disable-auto-resizing="true"
            :after-close="focusEditorIfBody"
            @ready="onEditorReady"
          />
        </Teleport>
        <Teleport v-if="partSlot('left')" :to="partSlot('left')">
          <PrimarySidebarPart
            ref="primarySidebarPart"
            :side="primarySide"
            :visible-views="visiblePanels"
            :inert="!visibleRegions.has('left')"
            @activate="(id, keyboard) => activateView(id, keyboard, false)"
            @menu="openPrimarySidebarContextMenu"
          />
        </Teleport>
        <Teleport v-if="partSlot('right')" :to="partSlot('right')">
          <KeepAlive :max="8">
            <ScopeProvider :key="activeWorkspaceScope.id" :scope="activeWorkspaceScope">
              <SecondarySidebarPart
                ref="secondarySidebarPart"
                :side="secondarySide"
                :visible-views="visibleSecondaryPanels"
                :inert="!visibleRegions.has('right')"
                @activate="(id, keyboard) => activateView(id, keyboard, false)"
                @menu="(event) => openViewPartContextMenu('right', event)"
                @activity-menu="openSecondaryContextMenu"
              />
            </ScopeProvider>
          </KeepAlive>
        </Teleport>
        <Teleport v-if="partSlot('below')" :to="partSlot('below')">
          <BottomPanelPart
            :inert="!visibleRegions.has('below')"
            @menu="(event) => openViewPartContextMenu('below', event)"
          />
        </Teleport>
      </main>
      <ActivityBar
        v-if="!isExclusiveTab && secondarySide === 'right' && secondaryActivityBarLocation === 'side'"
        ref="secondarySideActivityBar"
        position="side"
        side="right"
        :views="secondaryViews"
        :visible="visibleSecondaryPanels"
        @activate="activateView"
        @reorder="(id, targetId, position) => activeSecondarySidebar.move(id, targetId, position)"
        @contextmenu="openSecondaryContextMenu"
        @keydown="openSecondaryContextMenu"
      />
      <ActivityBar
        v-if="primarySide === 'right' && activityBarLocation === 'side'"
        ref="sideActivityBar"
        position="side"
        side="right"
        :views="primaryViews"
        :visible="visiblePanels"
        @activate="activateView"
        @reorder="(id, targetId, position) => primarySidebar.move(id, targetId, position)"
        @contextmenu="openPrimarySidebarContextMenu"
        @keydown="openPrimarySidebarContextMenu"
      >
        <span class="spacer" />
        <WorkbenchManageMenu
          ref="manageMenu"
          side="left"
          :groups="manageMenuGroups"
        />
      </ActivityBar>
    </div>
    <TooltipProvider :delay-duration="400">
      <footer class="statusbar" tabindex="-1" aria-label="Status Bar"
        @contextmenu="openStatusBarContextMenu($event)"
        @keydown="navigateStatusBar($event); openStatusBarContextMenu($event)">
        <template v-for="item in leftStatusItems" :key="item.id">
          <component :is="item.component" v-if="item.component" />
          <WorkbenchStatusItem
            v-else
            :item="item"
            :dark="theme === 'dark'"
            @activate="activateStatus"
          />
        </template>
        <StatusBarSlot />
        <span class="spacer" />
        <template v-for="item in rightStatusItems" :key="item.id">
          <component :is="item.component" v-if="item.component" />
          <WorkbenchStatusItem
            v-else
            :item="item"
            :dark="theme === 'dark'"
            @activate="activateStatus"
          />
        </template>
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
    <DialogRoot v-model:open="keybindingsOpen">
      <DialogPortal>
        <DialogOverlay class="dialog-overlay settings-backdrop" />
        <DialogContent
          class="settings-dialog"
          aria-modal="true"
          @open-auto-focus="focusKeybindings"
          @close-auto-focus="restoreKeybindingsFocus"
          @escape-key-down="($event.isComposing || $event.keyCode === 229) && $event.preventDefault()"
        >
          <header class="settings-dialog-titlebar">
            <DialogTitle class="settings-dialog-title">Keyboard Shortcuts</DialogTitle>
            <div class="settings-dialog-actions">
              <DialogClose as-child>
                <IconButton icon="i-codicon-close" label="Close Keyboard Shortcuts" />
              </DialogClose>
            </div>
          </header>
          <DialogDescription class="sr-only"
            >View and customize keyboard shortcuts across the workbench.</DialogDescription
          >
          <KeybindingsEditor
            ref="keybindingsEditorRef"
            class="keybindings-dialog-body"
            :shortcuts="keybindingsEditorShortcuts"
          />
        </DialogContent>
      </DialogPortal>
    </DialogRoot>
    <QuickInputModal />
    <FilePickerHost />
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
  background: var(--vscode-titleBar-activeForeground, var(--strong));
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

.keybindings-dialog-body {
  flex: 1 1 auto;
  min-height: 0;
  height: auto;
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
  background: var(--vscode-titleBar-activeBackground, var(--surface));
  color: var(--vscode-titleBar-activeForeground, var(--fg));
  border-bottom: 1px solid var(--vscode-titleBar-border, var(--border));
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  padding: 0 8px 0 0;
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
  border: 1px solid var(--vscode-commandCenter-border, var(--control-border));
  border-radius: 4px;
  display: flex;
  align-items: center;
  padding: 0 6px;
  gap: 6px;
  font-size: 12px;
  color: var(--vscode-commandCenter-foreground, var(--muted));
  background: var(--vscode-commandCenter-background, transparent);
}

.command-center > span:nth-child(2) {
  flex: 1;
  text-align: left;
}

.command-center:hover {
  background: var(--vscode-commandCenter-activeBackground, var(--hover));
  color: var(--vscode-commandCenter-activeForeground, var(--vscode-commandCenter-foreground, var(--muted)));
  border-color: var(--vscode-commandCenter-activeBorder, var(--subtle));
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
  gap: 2px;
  min-width: 260px;
  justify-content: flex-end;
}

.titlebar-actions :deep(.icon-button) {
  color: var(--vscode-titleBar-activeForeground, var(--muted));
}

.titlebar-actions :deep(.icon-button:hover) {
  color: var(--vscode-titleBar-activeForeground, var(--strong));
}

.workbench-body {
  display: flex;
  flex: 1;
  min-height: 0;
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
  color: var(--vscode-titleBar-activeForeground, var(--muted));
}

.titlebar-manage :deep(.manage-button:hover),
.titlebar-manage :deep(.manage-button[data-state="open"]) {
  color: var(--vscode-titleBar-activeForeground, var(--strong));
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

.workbench-grid {
  width: 100%;
  height: 100%;
}

.workbench-grid :deep(.dv-split-view-container > .dv-view-container > .dv-view:not(.visible)) {
  display: none;
}

.workbench-body[data-primary-side="left"] :deep(.workbench-view-part.left),
.workbench-body[data-secondary-side="left"] :deep(.workbench-view-part.right) {
  border-right: 1px solid var(--border);
}

.workbench-body[data-primary-side="right"] :deep(.workbench-view-part.left),
.workbench-body[data-secondary-side="right"] :deep(.workbench-view-part.right) {
  border-left: 1px solid var(--border);
}

.statusbar {
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
  padding: 0 2px;
  height: 22px;
  min-height: 22px;
  display: flex;
  align-items: center;
  background: var(--vscode-statusBar-background, var(--surface));
  box-shadow: inset 0 1px var(--vscode-statusBar-border, var(--border));
  color: var(--vscode-statusBar-foreground, var(--muted));
  font-size: 12px;
  line-height: 1;
  gap: 6px;
  user-select: none;
}

.statusbar :deep(.statusbar-item) {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 100%;
  padding: 0 5px;
  border-radius: 0;
  background: var(--status-item-background, transparent);
  color: var(--status-item-foreground, inherit);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.statusbar :deep(button.statusbar-item:hover),
.statusbar :deep(button.statusbar-item[data-state="open"]) {
  background: var(--status-item-hover, var(--vscode-statusBarItem-hoverBackground, color-mix(in srgb, var(--surface), var(--fg) 15%)));
  color: var(--status-item-hover-foreground, var(--status-item-foreground, var(--vscode-statusBarItem-hoverForeground, var(--fg))));
}

.statusbar :deep(button.statusbar-item:active) {
  background: var(--status-item-pressed, var(--vscode-statusBarItem-activeBackground, color-mix(in srgb, var(--surface), var(--fg) 26%)));
  color: var(--status-item-foreground, var(--vscode-statusBar-foreground, var(--fg)));
}

.statusbar:focus-visible {
  outline-color: var(--vscode-statusBar-focusBorder, var(--selection-border));
}

.statusbar :deep(.statusbar-item:focus-visible) {
  outline-color: var(--vscode-statusBarItem-focusBorder, var(--selection-border));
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

import {
  LayoutPriority,
  type DockviewApi,
  type GridviewApi,
  type IGridviewPanel,
} from "dockview-vue";
import { shallowRef, watch, type WatchStopHandle } from "vue";
import type { UiPanelService } from "@harness/ui-panel";
import type { UiPrimarySidebarService } from "@harness/ui-primary-sidebar";
import type { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import type { UiTabsService } from "@harness/ui-tabs";

export type ViewPartId = "left" | "right" | "below";

export type LayoutSlot = "outerStart" | "innerStart" | "editor" | "panel" | "innerEnd" | "outerEnd";
type Side = "left" | "right";
const SIDE_SLOTS = ["outerStart", "innerStart", "innerEnd", "outerEnd"] as const;
type Group = NonNullable<ReturnType<DockviewApi["getGroup"]>>;
type EditorLayout = ReturnType<DockviewApi["toJSON"]>;
type Node = EditorLayout["grid"]["root"];

export interface SavedWorkbenchLayout {
  readonly widths?: Partial<Record<Side, number>>;
  readonly height?: number;
  readonly preferred?: Side;
  readonly lastEditor?: string;
  readonly editor?: EditorLayout;
}

const RESTORE_MARGIN = 32;
const EDITOR_MINIMUM = 300;
const MINIMUM: Record<Side, number> = { left: 200, right: 210 };
const DEFAULT_WIDTH: Record<Side, number> = { left: 250, right: 290 };
const DEFAULT_HEIGHT = 190;

function children(node: Node): Node[] {
  return node.type === "branch" ? (node.data as Node[]) : [];
}

function leafId(node: Node): string {
  return (node.data as { id: string }).id;
}

export function slotOf(part: ViewPartId, side: Side): LayoutSlot {
  if (part === "below") return "panel";
  if (part === "left") return side === "left" ? "outerStart" : "outerEnd";
  return side === "left" ? "innerStart" : "innerEnd";
}

export function buildWorkbenchGrid(grid: GridviewApi, mount: (slot: LayoutSlot, element: HTMLElement) => void) {
  const add = (
    id: LayoutSlot,
    position?: { referencePanel: string; direction: "left" | "right" | "below" },
  ) =>
    grid.addPanel({
      id,
      component: "slot",
      params: { mount: (element: HTMLElement) => mount(id, element) },
      position,
      priority: id === "editor" ? LayoutPriority.High : LayoutPriority.Low,
      minimumWidth: 0,
      minimumHeight: 0,
    });
  add("editor");
  add("innerStart", { referencePanel: "editor", direction: "left" });
  add("outerStart", { referencePanel: "innerStart", direction: "left" });
  add("innerEnd", { referencePanel: "editor", direction: "right" });
  add("outerEnd", { referencePanel: "innerEnd", direction: "right" });
  add("panel", { referencePanel: "editor", direction: "below" });
}

// See #975: automatic hiding is a projection, never the user's saved visibility.
export function createWorkbenchLayout(options: {
  grid: GridviewApi;
  editor: DockviewApi;
  container: HTMLElement;
  primarySidebar: UiPrimarySidebarService;
  secondarySidebar: UiSecondarySidebarService;
  bottomPanel: UiPanelService;
  tabs: UiTabsService;
  wantsPart: (part: ViewPartId) => boolean;
  onChange: () => void;
  onFocusHidden: (part?: ViewPartId) => void;
  saved?: SavedWorkbenchLayout;
}) {
  const {
    grid,
    editor,
    container,
    primarySidebar,
    secondarySidebar,
    bottomPanel,
    tabs,
    wantsPart: wanted,
  } = options;
  const widths: Record<Side, number> = {
    left: options.saved?.widths?.left ?? DEFAULT_WIDTH.left,
    right: options.saved?.widths?.right ?? DEFAULT_WIDTH.right,
  };
  let height = options.saved?.height ?? DEFAULT_HEIGHT;
  let preferred: Side = options.saved?.preferred ?? "left";
  let lastEditor = options.saved?.lastEditor ?? editor.activeGroup?.id;
  let requested: Side | undefined;
  let exclusive = false;
  let applying = false;
  let queued = false;
  let disposed = false;
  let dragging = false;
  let dragSizes = new Map<IGridviewPanel, { width: number; height: number }>();
  const autoHidden = new Set<string>();
  const hiddenSides = new Set<Side>();
  const snapEnabled = new Set<LayoutSlot>();
  const editorMinimums = new WeakMap<Group, number>();
  const shown = shallowRef<ReadonlySet<ViewPartId | "editor">>(new Set());

  const sideSlot = (part: Side) =>
    slotOf(part, part === "left" ? primarySidebar.side.value : secondarySidebar.side.value);
  const slot = (id: LayoutSlot) => grid.getPanel(id)!;
  for (const id of SIDE_SLOTS) {
    Object.defineProperty(slot(id), "snap", {
      get: () => snapEnabled.has(id),
      configurable: true,
    });
  }
  const partElement = (part: ViewPartId) =>
    container.querySelector<HTMLElement>(`[data-workbench-part="${part}"]`);

  function schedule() {
    if (queued || disposed) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (!disposed) refresh();
    });
  }

  function minimumOf(group: Group) {
    if (!editorMinimums.has(group)) editorMinimums.set(group, group.minimumWidth);
    return editorMinimums.get(group)!;
  }

  function refresh() {
    const width = container.clientWidth;
    const containerHeight = container.clientHeight;
    if (applying || width <= 0 || containerHeight <= 0) return;
    for (const id of autoHidden) {
      if (!editor.getGroup(id)) autoHidden.delete(id);
    }
    if (dragging) return;
    if (editor.activeGroup) lastEditor = editor.activeGroup.id;

    const groups = editor.groups;
    const anchor = groups.find((group) => group.id === lastEditor) ?? groups[0];
    const editorRoot = groups.length ? editor.toJSON().grid : undefined;
    const sides = (["left", "right"] as const)
      .filter(wanted)
      .sort((a, b) => Number(b === preferred) - Number(a === preferred));
    const limit = (minimum: number) => Math.min(width, minimum);
    function editorWidth(visible: ReadonlySet<string>) {
      const required = (node: Node, horizontal: boolean): number => {
        if (node.type === "leaf") {
          const group = editor.getGroup(leafId(node));
          return group && visible.has(group.id) ? limit(minimumOf(group)) : 0;
        }
        const sizes = children(node).map((child) => required(child, !horizontal));
        return horizontal ? sizes.reduce((sum, size) => sum + size, 0) : Math.max(0, ...sizes);
      };
      const content = editorRoot
        ? required(editorRoot.root, editorRoot.orientation === "HORIZONTAL")
        : 0;
      return Math.max(limit(EDITOR_MINIMUM), content);
    }
    const editorGroups = new Set(
      groups.filter((group) => !autoHidden.has(group.id)).map((group) => group.id),
    );
    if (anchor) editorGroups.add(anchor.id);
    const visibleSides = new Set<Side>(sides.filter((side) => !hiddenSides.has(side)));
    if (requested && wanted(requested)) visibleSides.add(requested);
    const sidesWidth = (sizes?: Map<Side, number>) =>
      [...visibleSides].reduce((sum, side) => sum + (sizes?.get(side) ?? limit(MINIMUM[side])), 0);
    const cost = (sizes?: Map<Side, number>) => editorWidth(editorGroups) + sidesWidth(sizes);

    const removable: Array<Side | Group> = [
      ...sides.toReversed(),
      ...groups.filter((group) => group !== anchor),
    ];
    for (const item of removable) {
      if (cost() <= width) break;
      if (typeof item === "string") {
        if (item !== requested) visibleSides.delete(item);
      } else editorGroups.delete(item.id);
    }
    exclusive = Boolean(requested && visibleSides.has(requested) && cost() > width);
    if (exclusive) {
      visibleSides.clear();
      visibleSides.add(requested!);
    } else {
      for (const item of [...groups, ...sides]) {
        if (typeof item === "string") {
          if (visibleSides.has(item)) continue;
          visibleSides.add(item);
          if (cost() + RESTORE_MARGIN > width) visibleSides.delete(item);
        } else {
          if (editorGroups.has(item.id)) continue;
          editorGroups.add(item.id);
          if (cost() + RESTORE_MARGIN > width) editorGroups.delete(item.id);
        }
      }
    }
    const sizes = new Map<Side, number>();
    if (exclusive) sizes.set(requested!, width);
    else {
      for (const side of sides) {
        if (!visibleSides.has(side)) continue;
        sizes.set(side, limit(MINIMUM[side]));
      }
      for (const side of sides) {
        if (!visibleSides.has(side)) continue;
        const minimum = limit(MINIMUM[side]);
        sizes.set(side, Math.max(minimum, Math.min(widths[side], minimum + width - cost(sizes))));
      }
    }

    const nextShown = new Set<ViewPartId | "editor">(visibleSides);
    const showEditor = !exclusive;
    const showPanel = showEditor && wanted("below");
    if (showEditor) nextShown.add("editor");
    if (showPanel) nextShown.add("below");
    const focused = (["left", "right", "below"] as const).find(
      (part) =>
        shown.value.has(part) &&
        !nextShown.has(part) &&
        partElement(part)?.contains(document.activeElement),
    );

    const focusedEditor = shown.value.has("editor") && !showEditor &&
      container.querySelector(".editor-part")?.contains(document.activeElement);

    applying = true;
    try {
      for (const group of groups) {
        if (!editorGroups.has(group.id) && showEditor) autoHidden.add(group.id);
        else if (editorGroups.has(group.id)) autoHidden.delete(group.id);
        const visible = editorGroups.has(group.id);
        if (group.api.isVisible !== visible) group.api.setVisible(visible);
        group.element.inert = !visible;
        const minimum = limit(minimumOf(group));
        if (group.minimumWidth !== minimum) group.api.setConstraints({ minimumWidth: minimum });
      }
      if (grid.width !== width || grid.height !== containerHeight) grid.layout(width, containerHeight);
      const setVisible = (id: LayoutSlot, visible: boolean) => {
        if (slot(id).api.isVisible !== visible) slot(id).api.setVisible(visible);
      };
      const constrain = (id: LayoutSlot, minimumWidth: number, minimumHeight = 0) => {
        const panel = slot(id);
        if (panel.minimumWidth !== minimumWidth || panel.minimumHeight !== minimumHeight) {
          panel.api.setConstraints({ minimumWidth, minimumHeight });
        }
      };
      const activeSlots = new Map<LayoutSlot, Side>([
        [sideSlot("left"), "left"],
        [sideSlot("right"), "right"],
      ]);
      hiddenSides.clear();
      snapEnabled.clear();
      for (const id of SIDE_SLOTS) {
        const part = activeSlots.get(id);
        const visible = part !== undefined && visibleSides.has(part);
        if (part !== undefined && wanted(part) && !visible) hiddenSides.add(part);
        if (visible) snapEnabled.add(id);
        setVisible(id, visible);
        constrain(id, visible ? limit(MINIMUM[part!]) : 0);
      }
      const verticalMinimum = Math.min(90, containerHeight / 2);
      setVisible("editor", showEditor);
      constrain(
        "editor",
        showEditor ? editorWidth(editorGroups) : 0,
        showPanel ? verticalMinimum : 0,
      );
      setVisible("panel", showPanel);
      constrain("panel", 0, showPanel ? verticalMinimum : 0);
      for (const [side, size] of sizes) {
        if (Math.abs(slot(sideSlot(side)).width - size) > 1) slot(sideSlot(side)).api.setSize({ width: size });
      }
      const panelHeight = Math.min(height, containerHeight - verticalMinimum);
      if (showPanel && Math.abs(slot("panel").height - panelHeight) > 1) {
        slot("panel").api.setSize({ height: panelHeight });
      }
      shown.value = nextShown;
      if (!exclusive) requested = undefined;
      options.onChange();
      if (focused || focusedEditor) options.onFocusHidden(exclusive ? requested : undefined);
    } finally {
      applying = false;
    }
  }

  function serialize(): SavedWorkbenchLayout {
    const layout = editor.toJSON();
    function restoreIntent(node: Node) {
      node.visible = true;
      if (node.type === "branch") children(node).forEach(restoreIntent);
      else {
        const group = editor.getGroup(leafId(node));
        if (group && editorMinimums.has(group)) {
          (node.data as { minimumWidth?: number }).minimumWidth = editorMinimums.get(group);
        }
      }
    }
    restoreIntent(layout.grid.root);
    return { widths: { ...widths }, height, preferred, lastEditor, editor: layout };
  }

  const stops: WatchStopHandle[] = [
    watch(() => [wanted("left"), wanted("right"), wanted("below")], schedule),
    watch(primarySidebar.revealed, (event) => {
      if (!event) return;
      preferred = "left";
      requested = "left";
      schedule();
    }),
    watch(secondarySidebar.revealed, (event) => {
      if (!event) return;
      preferred = "right";
      requested = "right";
      schedule();
    }),
    watch(bottomPanel.revealed, (event) => {
      if (!event) return;
      requested = undefined;
      schedule();
    }),
    watch(tabs.revealed, (event) => {
      const group = event && editor.getPanel(event.panelId)?.group;
      if (group) lastEditor = group.id;
      requested = undefined;
      schedule();
    }),
    watch(() => [primarySidebar.side.value, secondarySidebar.side.value], schedule),
  ];
  const syncEditorSize = (width: number, editorHeight: number) => {
    if (width > 0 && editorHeight > 0) editor.layout(width, editorHeight);
  };
  const subscriptions = [
    slot("editor").api.onDidDimensionsChange(({ width, height: editorHeight }) =>
      syncEditorSize(width, editorHeight),
    ),
    editor.onDidLayoutChange(schedule),
    editor.onDidActiveGroupChange((group) => {
      if (applying || !group) return;
      lastEditor = group.id;
      requested = undefined;
      schedule();
    }),
  ];
  const observer = new ResizeObserver(schedule);
  observer.observe(container);
  const pointerDown = (event: PointerEvent) => {
    if (!(event.target instanceof Element) || !event.target.closest(".dv-sash")) return;
    dragging = true;
    dragSizes = new Map(grid.panels.map((panel) => [panel, { width: panel.width, height: panel.height }]));
  };
  const pointerUp = () => {
    if (!dragging) return;
    dragging = false;
    for (const side of ["left", "right"] as const) {
      const panel = slot(sideSlot(side));
      if (!shown.value.has(side)) continue;
      if (!panel.api.isVisible) {
        if (side === "left") primarySidebar.hide();
        else secondarySidebar.hide();
      } else if (Math.abs(panel.width - (dragSizes.get(panel)?.width ?? 0)) > 1) {
        widths[side] = panel.width;
      }
    }
    const panel = slot("panel");
    if (shown.value.has("below") && Math.abs(panel.height - (dragSizes.get(panel)?.height ?? 0)) > 1) {
      height = panel.height;
    }
    schedule();
  };
  container.addEventListener("pointerdown", pointerDown, true);
  window.addEventListener("pointerup", pointerUp);
  window.addEventListener("pointercancel", pointerUp);
  window.addEventListener("blur", pointerUp);
  refresh();
  syncEditorSize(slot("editor").width, slot("editor").height);

  return {
    shown,
    refresh,
    serialize,
    setLastEditor(id: string | undefined) {
      lastEditor = id;
    },
    dismiss() {
      if (!exclusive) return false;
      requested = undefined;
      refresh();
      options.onFocusHidden();
      return true;
    },
    dispose() {
      disposed = true;
      observer.disconnect();
      stops.forEach((stop) => stop());
      subscriptions.forEach((subscription) => subscription.dispose());
      container.removeEventListener("pointerdown", pointerDown, true);
      window.removeEventListener("pointerup", pointerUp);
      window.removeEventListener("pointercancel", pointerUp);
      window.removeEventListener("blur", pointerUp);
    },
  };
}

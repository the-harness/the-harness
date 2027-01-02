import type { IDockviewPanel } from "dockview-vue";
import { nextTick } from "vue";

export class TabFocusTracker {
  private readonly memory = new Map<string, WeakRef<HTMLElement>>();
  private readonly listeners = new Map<string, () => void>();

  track(panel: IDockviewPanel): void {
    this.listeners.get(panel.id)?.();
    const content = panel.view.content.element;
    const onFocusIn = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement && content.contains(event.target)) {
        this.memory.set(panel.id, new WeakRef(event.target));
      }
    };
    content.addEventListener("focusin", onFocusIn, { passive: true });
    this.listeners.set(panel.id, () => {
      content.removeEventListener("focusin", onFocusIn);
    });
  }

  untrack(panelId: string): void {
    this.listeners.get(panelId)?.();
    this.listeners.delete(panelId);
    this.memory.delete(panelId);
  }

  private focusRemembered(active: IDockviewPanel): void {
    const content = active.view.content.element;
    const remembered = this.memory.get(active.id)?.deref();
    if (
      remembered &&
      content.contains(remembered) &&
      remembered.getClientRects().length > 0 &&
      !remembered.closest("[inert]")
    ) {
      remembered.focus({ preventScroll: true });
    }
  }

  restore(
    panel: IDockviewPanel | undefined,
    getActivePanel: () => IDockviewPanel | undefined,
    isCurrent: () => boolean,
  ): void {
    if (!panel || typeof document === "undefined") return;
    const targetId = panel.id;
    void nextTick(() => {
      if (!isCurrent()) return;
      const active = getActivePanel();
      if (!active || active.id !== targetId) return;
      const source = document.activeElement;
      if (active.view.content.element.contains(source)) return;
      if (active.api.renderer !== "always") {
        this.focusRemembered(active);
        return;
      }
      // Dockview makes keep-mounted panel overlays visible on the next frame.
      requestAnimationFrame(() => {
        if (isCurrent() && getActivePanel() === active && document.activeElement === source) {
          this.focusRemembered(active);
        }
      });
    });
  }

  // Dockview activates split groups on pointerdown, so focus restored in a microtask
  // gets overwritten by mousedown focusing .dv-tab. Restore again on click without
  // blocking mousedown (which would suppress HTML5 tab dragging).
  watchTabClicks(
    root: Document,
    getActivePanel: () => IDockviewPanel | undefined,
    isCurrent: () => boolean,
  ): () => void {
    const onClick = (event: MouseEvent) => {
      if (event.button !== 0 || event.defaultPrevented || event.detail === 0 || !isCurrent()) return;
      const target = event.target;
      if (!(target instanceof Element) || target.closest("button")) return;
      const dvTab = target.closest<HTMLElement>(".dv-tab");
      if (!dvTab || root.activeElement !== dvTab) return;
      const tabId = dvTab.querySelector<HTMLElement>("[data-tab-id]")?.dataset.tabId;
      if (!tabId) return;
      const active = getActivePanel();
      if (!active || active.id !== tabId) return;
      this.focusRemembered(active);
    };
    root.addEventListener("click", onClick);
    return () => root.removeEventListener("click", onClick);
  }

  clear(): void {
    this.listeners.forEach((dispose) => dispose());
    this.listeners.clear();
    this.memory.clear();
  }
}

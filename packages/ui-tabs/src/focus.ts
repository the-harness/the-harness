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
      const content = active.view.content.element;
      if (content.contains(document.activeElement)) return;
      const remembered = this.memory.get(targetId)?.deref();
      if (
        remembered &&
        content.contains(remembered) &&
        remembered.getClientRects().length > 0 &&
        !remembered.closest("[inert]")
      ) {
        remembered.focus({ preventScroll: true });
      }
    });
  }

  clear(): void {
    this.listeners.forEach((dispose) => dispose());
    this.listeners.clear();
    this.memory.clear();
  }
}

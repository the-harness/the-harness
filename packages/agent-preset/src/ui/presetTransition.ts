import type { Ref } from "vue";

const headerIcons = new Map<string, Ref<HTMLElement | undefined>>();

export function bindHeaderPresetIcon(sessionId: string, icon: Ref<HTMLElement | undefined>): () => void {
  headerIcons.set(sessionId, icon);
  return () => {
    if (headerIcons.get(sessionId) === icon) headerIcons.delete(sessionId);
  };
}

export function getHeaderPresetIconRect(sessionId: string): DOMRect | undefined {
  return headerIcons.get(sessionId)?.value?.getBoundingClientRect();
}

import type { SessionId } from "@harness/session-manager/types";
import type { Ref } from "vue";

const headerIcons = new Map<SessionId, Ref<HTMLElement | undefined>>();

export function bindHeaderPresetIcon(sessionId: SessionId, icon: Ref<HTMLElement | undefined>): () => void {
  headerIcons.set(sessionId, icon);
  return () => {
    if (headerIcons.get(sessionId) === icon) headerIcons.delete(sessionId);
  };
}

export function getHeaderPresetIconRect(sessionId: SessionId): DOMRect | undefined {
  return headerIcons.get(sessionId)?.value?.getBoundingClientRect();
}

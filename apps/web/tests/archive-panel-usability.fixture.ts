import { brand } from "@harness/brand";
import type { Scope } from "@harness/di";
import type { SessionId } from "@harness/session-manager/types";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { UiSessionArchiveService, type ArchivedSessionView } from "@harness/session-archive/ui";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { UiNotificationService } from "@harness/ui-notifications";
import { scopeKey } from "@harness/ui-di";
import { createApp, h, provide, ref } from "vue";
import ArchivedSessionsPanel from "../../../packages/session-archive/src/panels/ArchivedSessionsPanel.vue";
import "../src/style.css";
import "virtual:uno.css";

const scenario = new URLSearchParams(location.search).get("scenario");
const title = scenario === "long" ? "Conversation_" + "0123456789".repeat(30) : "Saved discussion";
const items = ref<ArchivedSessionView[]>([{
  session: { id: brand<SessionId>("saved"), workspaceId: brand<WorkspaceId>("removed-workspace"), title, createdAt: 1, updatedAt: 1, meta: {} },
  archivedAt: 1,
}] as ArchivedSessionView[]);
const archive = { useArchived: () => ({ items, synced: ref(true) }), unarchive: (id: string) => { items.value = items.value.filter((item) => item.session.id !== id); }, remove: () => {} };
const workspace = { workspaces: ref([]), getWorkspace: () => undefined };
const services = new Map<unknown, unknown>([[UiSessionArchiveService, archive], [UiWorkspaceManagerService, workspace], [UiNotificationService, { showMessage: async () => 1 }]]);
createApp({ setup() {
  provide(scopeKey, { get: (id: unknown) => services.get(id) } as Scope);
  return () => h("main", { style: `width:${scenario === "narrow" ? 180 : 480}px;margin:24px;padding:12px;border:1px solid var(--border);background:var(--surface)` }, h(ArchivedSessionsPanel));
} }).mount("#app");

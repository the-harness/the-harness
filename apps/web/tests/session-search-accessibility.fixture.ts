import { brand } from "@harness/brand";
import type { MessageId } from "@harness/llm";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionSearchService } from "@harness/session-search/ui";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { ChatTabDescriptor } from "@harness/ui-chat-workbench";
import { UiTabsService } from "@harness/ui-tabs";
import { UiPrimarySidebarService } from "@harness/ui-primary-sidebar";
import { appScope } from "./app-scope.ts";

export function showSearchResults(): void {
  const scope = appScope();
  const search = scope.get(UiSessionSearchService);
  search.cancel();
  search.query.value = "search";
  search.searched.value = true;
  search.results.value = [{
    sessionId: brand<SessionId>("keyboard-search-result"),
    workspaceId: brand<WorkspaceId>("default"),
    title: "search conversation history",
    score: 1,
    layer: "user",
    updatedAt: Date.now(),
    topHits: [{ sessionId: brand<SessionId>("keyboard-search-result"), batchIndex: 0, timestamp: Date.now(), score: 1, source: "persisted", messageId: brand<MessageId>("hit"), layer: "user", seq: 0, snippet: "search matching conversation", matchRanges: [{ start: 0, end: 6 }] }],
    hasMoreHits: false,
  }];
  scope.get(UiPrimarySidebarService).open("search");
}

export function primaryTarget() {
  const descriptor = appScope().get(UiTabsService).get("primary")?.descriptor;
  if (descriptor instanceof ChatTabDescriptor) {
    return { kind: "session", id: descriptor.sessionId };
  }
  if (descriptor && "workspaceId" in descriptor && typeof descriptor.workspaceId === "string") {
    return { kind: "workspace", id: descriptor.workspaceId };
  }
  return undefined;
}

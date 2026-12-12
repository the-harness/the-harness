import { UiSessionSearchService } from "@harness/session-search/ui";
import { UiWorkbenchService } from "@harness/ui-workbench";
import { appScope } from "./app-scope.ts";

export function showSearchResults(): void {
  const scope = appScope();
  const search = scope.get(UiSessionSearchService);
  search.cancel();
  search.query.value = "search";
  search.searched.value = true;
  search.results.value = [{
    sessionId: "keyboard-search-result",
    workspaceId: "default",
    title: "search conversation history",
    score: 1,
    layer: "user",
    updatedAt: Date.now(),
    topHits: [{ sessionId: "keyboard-search-result", batchIndex: 0, timestamp: Date.now(), score: 1, source: "persisted", messageId: "hit", layer: "user", seq: 0, snippet: "search matching conversation", matchRanges: [{ start: 0, end: 6 }] }],
    hasMoreHits: false,
  }];
  scope.get(UiWorkbenchService).open("search");
}

export function primaryTarget() {
  return appScope().get(UiWorkbenchService).primaryTarget.value;
}

import { Scope } from "@harness/di";
import { OsFsPath } from "@harness/fs";
import type { HarnessId } from "@harness/harness-identity/types";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { TransportClient } from "@harness/transport";
import { UiStorageService } from "@harness/ui-storage";
import { brand } from "@harness/brand";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiSessionTitleService } from "@harness/session-title/ui";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { NotificationCenter, UiNotificationService } from "@harness/ui-notifications";
import { UiSessionLauncherService } from "@harness/ui-session-launcher";
import { UiTabsService } from "@harness/ui-tabs";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { UiPrimarySidebarService } from "@harness/ui-primary-sidebar";
import { UiModelSelectionService } from "@harness/model-selection/ui";
import { UiScratchWorkspaceService } from "@harness/scratch-workspace/ui";
import { scopeKey } from "@harness/ui-di";
import { createApp, h, provide, reactive, ref } from "vue";
import ChatWelcomeHost from "../../../packages/ui-chat-workbench/src/components/ChatWelcomeHost.vue";
import "../src/style.css";
import "virtual:uno.css";

const creation = Promise.withResolvers<void>();
const failureStage = new URLSearchParams(location.search).get("stage") ?? "create";
let failNext = true;
let attempts = 0;
class FixtureSync extends StateSyncClientService {
  override use() {
    return {
      items: reactive({ items: [], synced: true }),
      digests: reactive({ items: new Map(), synced: true }),
    } as never;
  }
}
class FixtureTransport extends TransportClient {
  override async call(path: string) {
    if (path === "rpc:sessions.create") attempts++;
    const failurePath = failureStage === "init" ? "rpc:session-digest.init" : "rpc:sessions.create";
    if (failNext && path === failurePath) await creation.promise;
  }
  override async *stream() {}
}
const scope = Scope.createRoot();
scope.provideAll([
  UiStorageService,
  [TransportClient, FixtureTransport],
  StreamClientService,
  [StateSyncClientService, FixtureSync],
  RpcClientService,
  UiSessionManagerService,
  UiSessionDigestService,
  UiSessionTitleService,
  UiNotificationService,
]);
await scope.ready();
const sessions = scope.get(UiSessionManagerService);
const digests = scope.get(UiSessionDigestService);
const titles = scope.get(UiSessionTitleService);
const notifications = scope.get(UiNotificationService);
const workspace = {
  id: "scratch",
  name: "Scratch",
  executors: [{ folders: [OsFsPath.create({ harnessId: "local" as HarnessId, path: "/work/scratch" })] }],
};
const services = new Map<unknown, unknown>([
  [UiSessionManagerService, sessions],
  [UiSessionDigestService, digests],
  [UiSessionTitleService, titles],
  [UiNotificationService, notifications],
  [
    UiSessionLauncherService,
    {
      openDraft: (workspaceId?: WorkspaceId) => {
        const id = brand<SessionId>(crypto.randomUUID());
        const targetWorkspaceId = workspaceId ?? brand<WorkspaceId>("default");
        void digests.init(id, targetWorkspaceId).catch((error: unknown) => {
          sessions.remove(id);
          notifications.error("Could not create conversation", {
            detail: error instanceof Error ? error.message : undefined,
          });
        });
        return sessions.create({ id, draft: true });
      },
    },
  ],
  [UiWorkspaceManagerService, { workspaces: ref([workspace]), currentWorkspace: ref(workspace), activeWorkspaceId: ref("scratch"), synced: ref(true), getRemoteInfo: () => undefined }],
  [UiPrimarySidebarService, { panels: () => [] }],
  [UiTabsService, { openPrimary: () => undefined }],
  [UiModelSelectionService, { models: ref([{}]), ensureModels: async () => undefined }],
  [UiScratchWorkspaceService, { ensure: async () => workspace }],
]);
createApp({ setup() {
  provide(scopeKey, { get: (id: unknown) => services.get(id), getOptional: (id: unknown) => services.get(id) } as never);
  return () => h("main", { style: "height:100dvh;display:flex;flex-direction:column" }, [
    sessions.current.value ? h("section", [h("h1", "New conversation"), h("textarea", { "aria-label": "Message Harness" })]) : h(ChatWelcomeHost),
    h(NotificationCenter),
  ]);
} }).mount("#app");
Object.assign(window, { welcomeCreateFailure: {
  fail: () => { failNext = false; creation.reject(new Error("Conversation storage is temporarily unavailable")); },
  snapshot: () => ({ current: sessions.current.value?.id, prompts: notifications.prompts.value.map(prompt => prompt.message), attempts }),
} });

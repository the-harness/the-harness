import { Scope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { TransportClient } from "@harness/transport";
import { UiStorageService } from "@harness/ui-storage";
import { UiSessionsService } from "@harness/ui-sessions";
import { NotificationCenter, UiNotificationService } from "@harness/ui-notifications";
import { UiSessionLauncherService } from "@harness/ui-session-launcher";
import { UiWorkspaceService } from "@harness/ui-workspace";
import { UiWorkbenchService } from "@harness/ui-workbench";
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
  UiSessionsService,
  UiNotificationService,
]);
await scope.ready();
const sessions = scope.get(UiSessionsService);
const notifications = scope.get(UiNotificationService);
const workspace = { id: "scratch", name: "Scratch", folders: ["/work/scratch"], instructions: "" };
const services = new Map<unknown, unknown>([
  [UiSessionsService, sessions],
  [UiNotificationService, notifications],
  [UiSessionLauncherService, { openDraft: (id: string) => sessions.openDraft(id) }],
  [UiWorkspaceService, { workspaces: ref([workspace]), currentWorkspace: ref(workspace), activeWorkspaceId: ref("scratch"), synced: ref(true), getRemoteInfo: () => undefined }],
  [UiWorkbenchService, { panels: () => [], openPrimary: () => undefined }],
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

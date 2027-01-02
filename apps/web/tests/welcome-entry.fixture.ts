import { brand } from "@harness/brand";
import { Scope } from "@harness/di";
import { OsFsPath } from "@harness/fs";
import type { HarnessId } from "@harness/harness-identity/types";
import { UiModelSelectionService } from "@harness/model-selection/ui";
import { UiCommandsService } from "@harness/ui-commands";
import { scopeKey } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSessionLauncherService } from "@harness/ui-session-launcher";
import { UiSettingsService } from "@harness/ui-settings";
import { UiScratchWorkspaceService } from "@harness/scratch-workspace/ui";
import { UiTabsService } from "@harness/ui-tabs";
import { UiPrimarySidebarService } from "@harness/ui-primary-sidebar";
import { UiWorkspaceManagerService, workspaceFolders, type Workspace } from "@harness/ui-workspace";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { computed, createApp, h, provide, ref } from "vue";
import ChatWelcomeHost from "../../../packages/ui-chat-workbench/src/components/ChatWelcomeHost.vue";
import "virtual:uno.css";
import "../src/style.css";

const query = new URLSearchParams(location.search);
const calls = ref<string[]>([]);
const error = ref("");
const screen = ref("welcome");
const synced = ref(!query.has("pending-workspaces"));
const scratchRequest = Promise.withResolvers<void>();
if (!query.has("pending-scratch")) scratchRequest.resolve();
const commandScope = Scope.createRoot();
commandScope.provide(UiCommandsService);
await commandScope.ready();
const commands = commandScope.get(UiCommandsService);
commandScope.run(() => commands.useCommand("create-workspace", () => {
  calls.value.push("Create workspace opened");
}));
const p = (path: string, harnessId = "local") =>
  OsFsPath.create({ harnessId: harnessId as HarnessId, path });
const savedWorkspaces: Workspace[] = [
  { id: brand<WorkspaceId>("client"), name: "Project", executors: [{ folders: [p("/opt/team-one/apps/client")] }] },
  { id: brand<WorkspaceId>("server"), name: "Project", executors: [{ folders: [p("/srv/team-two/apps/client"), p("/srv/team-two/shared")] }] },
  { id: brand<WorkspaceId>("remote"), name: "Project", executors: [{ folders: [p("/opt/team-one/apps/client", "release")] }] },
];
const workspaces = ref<Workspace[]>(synced.value ? savedWorkspaces : []);
const activeWorkspaceId = ref(brand<WorkspaceId>("client"));
const models = ref<unknown[]>(query.has("pending-models") ? [] : [{}]);
const discovery = Promise.withResolvers<void>();
if (!query.has("pending-models")) discovery.resolve();
const scratch: Workspace = { id: brand<WorkspaceId>("scratch"), name: "Scratch", executors: [{ folders: [p("/work/scratch")] }] };
const services = new Map<unknown, unknown>([
  [UiCommandsService, commands],
  [UiPrimarySidebarService, { panels: () => query.has("commands-only") ? [] : [{ id: "sessions", titleActions: [{ id: "open-folder-as-workspace", run: () => commands.execute("create-workspace") }] }] }],
  [UiTabsService, { get: () => undefined }],
  [UiModelSelectionService, { models, ensureModels: () => discovery.promise }],
  [UiSessionLauncherService, { openDraft: (id: string) => {
    const target = workspaces.value.find((workspace) => workspace.id === id) ?? workspaces.value[0];
    calls.value.push(`Draft: ${id}; folders: ${workspaceFolders(target).map((folder) => folder.path).join(", ")}`);
  } }],
  [UiNotificationService, { error: (message: string) => { error.value = message; } }],
  [UiScratchWorkspaceService, { ensure: async () => {
    await scratchRequest.promise;
    if (query.has("scratch-error")) throw new Error("Scratch workspace is unavailable");
    workspaces.value.push(scratch);
    return scratch;
  } }],
  [UiWorkspaceManagerService, {
    workspaces, synced, currentWorkspace: computed(() => workspaces.value.find(({ id }) => id === activeWorkspaceId.value)), activeWorkspaceId,
    open: () => { if (query.has("navigation")) screen.value = "workspace"; return true; },
    getRemoteInfo: (id: string) => id === "remote" ? { harnessId: "release", name: "Release server" } : undefined,
  }],
]);
if (!query.has("without-settings")) services.set(UiSettingsService, { open: () => calls.value.push("Model providers opened") });
Object.assign(window, { welcomeAudit: {
  finishDiscovery: () => discovery.resolve(), calls, activeWorkspaceId,
  finishScratch: () => scratchRequest.resolve(),
  leaveWelcome: () => { screen.value = "editor"; },
  finishWorkspaces: () => { workspaces.value = savedWorkspaces; synced.value = true; },
} });
createApp({
  setup() {
    provide(scopeKey, { get: (id: unknown) => services.get(id), getOptional: (id: unknown) => services.get(id) } as any);
    return () => h("main", { style: "height:100dvh;display:flex;flex-direction:column" }, [
      screen.value === "welcome" ? h(ChatWelcomeHost) : h("h1", `${screen.value} opened`),
      error.value && h("p", { role: "alert" }, error.value),
      h("output", { "aria-label": "Opened actions", style: "padding:12px;border-top:1px solid var(--border)" }, calls.value.join("\n") || "No action opened"),
    ]);
  },
}).mount("#app");

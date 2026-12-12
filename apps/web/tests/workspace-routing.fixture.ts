import { brand } from "@harness/brand";
import { Scope, type ServiceEntries } from "@harness/di";
import { UiGatewayService } from "@harness/gateway/ui";
import { AgentPresetStateSyncContract } from "@harness/agent-preset/contract";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { provideScope } from "@harness/ui-di";
import { WorkspacePanel } from "@harness/ui-explorer";
import { FilePickerHost, UiFilePickerService } from "@harness/ui-file-picker";
import { UiSessionsService } from "@harness/ui-sessions";
import { UiStorageService } from "@harness/ui-storage";
import { UiWorkspaceService, WorkspaceRpcContract, WorkspaceStateSyncContract, type WorkspaceId } from "@harness/ui-workspace";
import { FilePickerRpcContract } from "@harness/workspace-fs/file-picker-contract";
import { createApp, h, reactive, shallowRef } from "vue";
import "virtual:uno.css";
import "../src/style.css";

const local = reactive([{ id: "local", name: "Local workspace", folders: ["/local-project"], instructions: "", defaultPresetId: "local-agent" }]);
const remote = reactive([{ id: "remote", name: "Remote workspace", folders: ["/remote-project"], instructions: "Remote instructions", defaultPresetId: "remote-agent" }]);
const calls: string[] = [];
const localPresets = reactive({
  value: [{ id: "local-agent", name: "Local coding agent" }],
  synced: true,
});
const remotePresets = reactive({
  value: [{ id: "remote-agent", name: "Remote coding agent" }],
  synced: true,
});
function rpc(host: "local" | "remote") {
  return {
    use(contract: unknown) {
      if (contract === WorkspaceRpcContract) return {
        browseRoot: async () => ({ root: `/${host}-project` }),
        readDir: async () => ({ entries: [], truncated: false }),
      };
      if (contract === FilePickerRpcContract) return {
        async list(options: { path?: string; includeFiles?: boolean }) {
          calls.push(`picker:${host}`);
          const path = options.path || `/${host}-project`;
          return { path, home: "/home/test", parent: "/", separator: "/", truncated: false,
            entries: [{ name: `${host}-folder`, path: `${path}/${host}-folder`, type: "directory" }] };
        },
        resolveSavePath: async ({ directory, name }: { directory: string; name: string }) => ({ path: `${directory}/${name}`, exists: false }),
      };
      throw new Error("Unexpected RPC contract");
    },
  };
}
class LocalRpc extends RpcClientService { constructor() { return rpc("local") as LocalRpc; } }
class RemoteRpc extends RpcClientService { constructor() { return rpc("remote") as RemoteRpc; } }
class LocalSync extends StateSyncClientService {
  constructor() {
    return {
      use: (contract: unknown) =>
        contract === AgentPresetStateSyncContract
          ? { presets: localPresets }
          : { items: { items: local, synced: true } },
    } as LocalSync;
  }
}
class RemoteSync extends StateSyncClientService {
  constructor() {
    return {
      use: (contract: unknown) =>
        contract === AgentPresetStateSyncContract
          ? { presets: remotePresets }
          : { items: { items: remote, synced: true } },
    } as RemoteSync;
  }
}
class Storage extends UiStorageService { constructor() { return { use: () => reactive({ activeWorkspaceId: "remote", lastPickerParent: "" }) } as Storage; } }
class Sessions extends UiSessionsService { constructor() { return { current: shallowRef(null) } as Sessions; } }
class Streams extends StreamClientService { constructor() { return { use: () => ({ async *watchRoots() {} }) } as Streams; } }
const scope = Scope.createRoot();
const remoteScope = scope.createChild();
class Gateway extends UiGatewayService { constructor() { return {
  defaultHarnessId: shallowRef("local-host"),
  harnesses: shallowRef([{ harnessId: "remote-host", name: "Remote host", status: "connected", kind: "ssh" }]),
  scope: () => remoteScope,
} as Gateway; } }
remoteScope.provideAll([[RpcClientService, RemoteRpc], [StateSyncClientService, RemoteSync]] as ServiceEntries);
scope.provideAll([
  [RpcClientService, LocalRpc], [StateSyncClientService, LocalSync], [StreamClientService, Streams],
  [UiStorageService, Storage], [UiSessionsService, Sessions], [UiGatewayService, Gateway],
  UiWorkspaceService, UiFilePickerService,
] as ServiceEntries);
await scope.ready();
const workspaces = scope.get(UiWorkspaceService);
createApp({ setup() {
  provideScope(scope);
  return () => h("main", { style: "height:100vh;display:flex;flex-direction:column" }, [
    h("div", [
      h("button", { onClick: () => select("local") }, "Select local workspace"),
      h("button", { onClick: () => select("remote") }, "Select remote workspace"),
      h("button", { onClick: () => workspaces.duplicateWorkspace(workspaces.activeWorkspaceId.value) }, "Duplicate workspace"),
    ]),
    h("output", { "aria-label": "Workspace host" }, workspaces.getRemoteInfo(workspaces.activeWorkspaceId.value)?.name ?? "Local host"),
    h(WorkspacePanel), h(FilePickerHost),
  ]);
} }).mount("#app");
export function select(id: string) { workspaces.activeWorkspaceId.value = brand<WorkspaceId>(id); }
export function state() { return { local: [...local], remote: [...remote], calls: [...calls] }; }
export function holdLocalPresets() { localPresets.synced = false; localPresets.value = []; }
export function releaseLocalPresets() { localPresets.value = [{ id: "local-agent", name: "Stale local coding agent" }]; localPresets.synced = true; }
export function openSave() { void scope.get(UiFilePickerService).pickSavePath({ initialPath: "/save", initialName: "draft.txt" }); }

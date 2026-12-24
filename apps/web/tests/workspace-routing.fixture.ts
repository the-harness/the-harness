import { brand } from "@harness/brand";
import { Scope, type ServiceEntries } from "@harness/di";
import { OsFsPath } from "@harness/fs";
import { UiGatewayService } from "@harness/gateway/ui";
import type { HarnessId } from "@harness/harness-identity/types";
import { AgentPresetStateSyncContract } from "@harness/agent-preset/contract";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { provideScope } from "@harness/ui-di";
import { WorkspacePanel } from "@harness/ui-workspace-settings";
import { FilePickerHost, UiFilePickerService } from "@harness/ui-file-picker";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiStorageService } from "@harness/ui-storage";
import {
  UiWorkspaceManagerService,
  WorkspaceBrowseRpcContract,
  workspaceFolders,
  type Workspace,
} from "@harness/ui-workspace";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { FilePickerRpcContract } from "@harness/workspace-fs/file-picker-contract";
import { createApp, h, reactive, shallowRef } from "vue";
import "virtual:uno.css";
import "../src/style.css";

const LOCAL_HARNESS = "local-host" as HarnessId;
const REMOTE_HARNESS = "remote-host" as HarnessId;
const osPath = (harnessId: HarnessId, path: string) =>
  OsFsPath.create({ harnessId, path });

const local = reactive<Workspace[]>([
  {
    id: brand<WorkspaceId>("local"),
    name: "Local workspace",
    executors: [{ folders: [osPath(LOCAL_HARNESS, "/local-project")] }],
    defaultPresetId: "local-agent",
  },
]);
const remote = reactive<Workspace[]>([
  {
    id: brand<WorkspaceId>("remote"),
    name: "Remote workspace",
    executors: [{ folders: [osPath(REMOTE_HARNESS, "/remote-project")] }],
    defaultPresetId: "remote-agent",
  },
]);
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
  const harnessId = host === "local" ? LOCAL_HARNESS : REMOTE_HARNESS;
  return {
    use(contract: unknown) {
      if (contract === WorkspaceBrowseRpcContract)
        return {
          readDir: async () => ({ ok: true, value: { entries: [], truncated: false } }),
          searchFiles: async () => ({ ok: true, value: { items: [], truncated: false } }),
          setSessionRoots: async () => undefined,
        };
      if (contract === FilePickerRpcContract)
        return {
          async list(options: { path?: string; includeFiles?: boolean }) {
            calls.push(`picker:${host}`);
            const path = options.path || `/${host}-project`;
            return {
              path: osPath(harnessId, path),
              home: osPath(harnessId, "/home/test"),
              parent: osPath(harnessId, "/"),
              separator: "/",
              truncated: false,
              entries: [
                {
                  name: `${host}-folder`,
                  path: osPath(harnessId, `${path}/${host}-folder`),
                  type: "directory",
                },
              ],
            };
          },
          resolveSavePath: async ({ directory, name }: { directory: string; name: string }) => ({
            path: osPath(harnessId, `${directory}/${name}`),
            exists: false,
          }),
        };
      throw new Error("Unexpected RPC contract");
    },
  };
}
class LocalRpc extends RpcClientService {
  constructor() {
    return rpc("local") as LocalRpc;
  }
}
class RemoteRpc extends RpcClientService {
  constructor() {
    return rpc("remote") as RemoteRpc;
  }
}
class LocalSync extends StateSyncClientService {
  constructor() {
    return {
      use: (contract: unknown) => {
        if (contract === AgentPresetStateSyncContract) {
          calls.push("presets:local");
          return { presets: localPresets };
        }
        return { items: { items: local, synced: true } };
      },
    } as LocalSync;
  }
}
class RemoteSync extends StateSyncClientService {
  constructor() {
    return {
      use: (contract: unknown) => {
        if (contract === AgentPresetStateSyncContract) {
          calls.push("presets:remote");
          return { presets: remotePresets };
        }
        return { items: { items: remote, synced: true } };
      },
    } as RemoteSync;
  }
}
class Storage extends UiStorageService {
  constructor() {
    return {
      use: () => reactive({ activeWorkspaceId: "remote", lastPickerParent: "" }),
    } as Storage;
  }
}
class Sessions extends UiSessionManagerService {
  constructor() {
    return { current: shallowRef(null) } as Sessions;
  }
}
const scope = Scope.createRoot();
const remoteScope = scope.createChild();
class Gateway extends UiGatewayService {
  constructor() {
    return {
      defaultHarnessId: shallowRef(LOCAL_HARNESS),
      harnesses: shallowRef([
        { harnessId: REMOTE_HARNESS, name: "Remote host", status: "connected", kind: "ssh" },
      ]),
      scope: () => remoteScope,
    } as Gateway;
  }
}
remoteScope.provideAll([
  [RpcClientService, RemoteRpc],
  [StateSyncClientService, RemoteSync],
] as ServiceEntries);
scope.provideAll([
  [RpcClientService, LocalRpc],
  [StateSyncClientService, LocalSync],
  [UiStorageService, Storage],
  [UiSessionManagerService, Sessions],
  [UiGatewayService, Gateway],
  UiWorkspaceManagerService,
  UiFilePickerService,
] as ServiceEntries);
await scope.ready();
const workspaces = scope.get(UiWorkspaceManagerService);
createApp({
  setup() {
    provideScope(scope);
    return () =>
      h("main", { style: "height:100vh;display:flex;flex-direction:column" }, [
        h("div", [
          h("button", { onClick: () => select("local") }, "Select local workspace"),
          h("button", { onClick: () => select("remote") }, "Select remote workspace"),
          h(
            "button",
            { onClick: () => workspaces.duplicateWorkspace(workspaces.activeWorkspaceId.value) },
            "Duplicate workspace",
          ),
        ]),
        h(
          "output",
          { "aria-label": "Workspace host" },
          workspaces.getRemoteInfo(workspaces.activeWorkspaceId.value)?.name ?? "Local host",
        ),
        h(WorkspacePanel),
        h(FilePickerHost),
      ]);
  },
}).mount("#app");
export function select(id: string) {
  workspaces.activeWorkspaceId.value = brand<WorkspaceId>(id);
}
export function state() {
  const serialize = (ws: Workspace) => ({
    ...ws,
    folders: workspaceFolders(ws).map((f) => f.path),
  });
  return { local: local.map(serialize), remote: remote.map(serialize), calls: [...calls] };
}
export function holdLocalPresets() {
  localPresets.synced = false;
  localPresets.value = [];
}
export function releaseLocalPresets() {
  localPresets.value = [{ id: "local-agent", name: "Stale local coding agent" }];
  localPresets.synced = true;
}
export function openSave() {
  void scope.get(UiFilePickerService).pickSavePath({
    initialPath: "/save",
    initialName: "draft.txt",
  });
}

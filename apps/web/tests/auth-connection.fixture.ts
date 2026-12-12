import { createApp, effectScope, h, ref, shallowRef } from "vue";
import { TooltipProvider } from "reka-ui";
import type { Scope } from "@harness/di";
import { FilePickerHost, UiFilePickerService, type FilePickerOpenOptions, type FilePickerSession } from "@harness/ui-file-picker";
import { AuthGate } from "@harness/ui-auth";
import { provideScope } from "@harness/ui-di";
import { WebTransportConnection } from "@harness/transport-web/client";
import { UiGatewayService } from "@harness/gateway/ui";
import { StateSyncClientService } from "@harness/state-sync";
import { RpcClientService } from "@harness/rpc";
import { UiNotificationService } from "@harness/ui-notifications";
import { QuickInputModal, UiQuickInputService } from "@harness/ui-quick-input";
import ConnectionStatus from "../../../packages/ui-workbench-shell/src/ConnectionStatus.vue";
import SshHarnessesSection from "../../../packages/harness-ssh/src/ui/SshHarnessesSection.vue";
import { addRemoteWorkspaceFromInput } from "../../../packages/ui-explorer/src/remoteWorkspace.ts";
import "../src/style.css";
import "virtual:uno.css";

let connection: WebTransportConnection;
let finishConnect: (() => void) | undefined;
let failConnect: (() => void) | undefined;
let connectCalls = 0;
let folderCalls = 0;
let finishAdd: (() => void) | undefined;
let configFails = false;
const notices = ref<string[]>([]);
const harnesses = ref([{ harnessId: "remote-test", name: "Synthetic devbox", kind: "ssh", location: "devbox.test", status: "idle" }]);

export function mount(mode: "auth" | "connection" | "remote" | "ssh-settings", options: { failConfig?: boolean; pendingAdd?: boolean } = {}) {
  configFails = options.failConfig ?? false;
  const lifetime = effectScope();
  const quickInput = lifetime.run(() => new UiQuickInputService())!;
  connection = lifetime.run(() => new WebTransportConnection())!;
  const filePicker = {
    activeSession: shallowRef<FilePickerSession | null>(null),
    menu: { resolve: () => [] },
    list: async () => ({ path: "/synthetic/workspace", home: "/synthetic", parentPath: "/synthetic", separator: "/", entries: [] }),
    pickOpen(options: FilePickerOpenOptions) {
      folderCalls++;
      return new Promise<undefined>((resolve) => { filePicker.activeSession.value = { ...options, mode: options.mode ?? "file", title: options.title ?? "Open", confirmLabel: options.confirmLabel ?? "Open", resolve: () => { filePicker.activeSession.value = null; resolve(undefined); } }; });
    },
  };
  const gateway = {
    harnesses,
    connect: async () => {
      connectCalls++;
      await new Promise<void>((resolve, reject) => { finishConnect = resolve; failConnect = () => reject(new Error("Synthetic connection failure")); });
    },
    scope: () => ({ get: () => ({}) }),
  };
  const notifications = { error: (text: string) => notices.value.push(text), info: (text: string) => notices.value.push(text) };
  const scope = { get(id: unknown) {
    if (id === WebTransportConnection) return connection;
    if (id === UiGatewayService) return gateway;
    if (id === UiNotificationService) return notifications;
    if (id === UiFilePickerService) return filePicker;
    if (id === UiQuickInputService) return quickInput;
    if (id === StateSyncClientService) return { use: () => ({ catalog: ref({ defaultHarnessId: "remote-test", items: harnesses.value }) }) };
    if (id === RpcClientService) return { use: () => ssh };
    throw new Error(`Missing fixture service: ${String(id)}`);
  } } as unknown as Scope;
  const ssh = {
    listConfigHosts: async () => {
      if (configFails) throw new Error("Synthetic config permission failure");
      return [{ alias: "devbox.test" }];
    },
    add: async () => {
      if (options.pendingAdd) await new Promise<void>((resolve) => { finishAdd = resolve; });
      return { harnessId: "remote-test" };
    },
    addConfigHost: async () => {},
  };
  createApp({ setup() {
    provideScope(scope);
    const remote = () => addRemoteWorkspaceFromInput(quickInput, ssh as never, gateway as never, notifications as never,
      filePicker as never, {} as never, {} as never);
    return () => mode === "auth" ? h(AuthGate, null, () => h("p", "Authenticated")) : h(TooltipProvider, null, () => [
      mode === "connection" ? h(ConnectionStatus) : mode === "ssh-settings" ? h(SshHarnessesSection) : h("button", { onClick: remote }, "Add remote workspace"),
      h(QuickInputModal),
      h(FilePickerHost),
      h("div", { role: "status" }, notices.value.join("\n")),
    ]);
  } }).mount("#app");
}
export function startConnection() { return connection.connect().catch(() => {}); }
export function setConnecting() { harnesses.value[0]!.status = "connecting"; }
export function resolveConnect() { finishConnect?.(); }
export function counts() { return { connectCalls, folderCalls }; }

export function rejectConnect() { failConnect?.(); }
export function resolveAdd() { finishAdd?.(); }

export function setConfigFailure(value: boolean) { configFails = value; }

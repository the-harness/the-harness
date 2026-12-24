import { createApp, effectScope, h, ref } from "vue";
import { UiGatewayService } from "@harness/gateway/ui";
import { RpcClientService } from "@harness/rpc";
import { provideScope } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { QuickInputModal, UiQuickInputService } from "@harness/ui-quick-input";
import type { Scope } from "@harness/di";
import type { AddSshHarnessInput, SshConfigHost } from "@harness/harness-ssh/contract";
import SshHarnessesSection from "../../../packages/harness-ssh/src/ui/SshHarnessesSection.vue";
import { addRemoteWorkspaceFromInput } from "../../../packages/harness-ssh/src/ui/remoteWorkspace.ts";
import "../src/style.css";
import "virtual:uno.css";

let configFailure = false;
let saveFailure = false;
let resolveConnection: (() => void) | undefined;
const added: AddSshHarnessInput[] = [];
const saved: SshConfigHost[] = [];
const notices = ref<string[]>([]);

export function mount(mode: "settings" | "remote", options: { configFailure?: boolean; saveFailure?: boolean } = {}) {
  configFailure = options.configFailure ?? false;
  saveFailure = options.saveFailure ?? false;
  const configHosts: SshConfigHost[] = [
    { alias: "build", hostName: "build.example.test", port: 2222 },
    { alias: "review", hostName: "review.example.test", port: 2200 },
  ];
  const lifetime = effectScope();
  const quickInput = lifetime.run(() => new UiQuickInputService())!;
  const ssh = {
    async listConfigHosts() {
      if (configFailure) throw new Error("Synthetic config permission failure");
      return configHosts;
    },
    async add(input: AddSshHarnessInput) {
      added.push(input);
      return { harnessId: "new-remote" };
    },
    async addConfigHost(input: SshConfigHost) {
      saved.push(input);
      if (input.alias.startsWith("!") || /(^|\/)\./.test(input.alias)) {
        throw new Error(`Invalid SSH host alias: ${input.alias}`);
      }
      if (saveFailure) throw new Error("Synthetic config write failure");
    },
  };
  const gateway = {
    harnesses: ref([]),
    async connect() {
      await new Promise<void>((resolve) => { resolveConnection = resolve; });
    },
    scope: () => ({ get: () => ({}) }),
  };
  const notifications = { error: (message: string) => notices.value.push(message), info: (message: string) => notices.value.push(message) };
  const scope = {
    get(token: unknown) {
      if (token === UiGatewayService) return gateway;
      if (token === RpcClientService) return { use: () => ssh };
      if (token === UiQuickInputService) return quickInput;
      if (token === UiNotificationService) return notifications;
      throw new Error(`Unexpected fixture service: ${String(token)}`);
    },
  } as unknown as Scope;
  createApp({ setup() {
    provideScope(scope);
    return () => h("main", { style: "max-width:720px;padding:16px" }, [
      mode === "settings" ? h(SshHarnessesSection) : h("button", {
        onClick: () => addRemoteWorkspaceFromInput(quickInput, ssh as never, gateway as never, notifications as never,
          { pickOpen: async () => undefined } as never, {} as never, {} as never),
      }, "Add remote workspace"),
      h(QuickInputModal),
      h("div", { role: "status", "aria-label": "Notifications", style: "white-space:pre-wrap" }, notices.value.join("\n")),
      h("button", { type: "button" }, "Outside action"),
    ]);
  } }).mount("#app");
}

export function setConfigFailure(value: boolean) { configFailure = value; }
export function setSaveFailure(value: boolean) { saveFailure = value; }
export function finishConnection() { resolveConnection?.(); }
export function requests() { return { added, saved }; }

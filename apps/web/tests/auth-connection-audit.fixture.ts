import { createApp, effectScope, h, ref } from "vue";
import { TooltipProvider } from "reka-ui";
import type { Scope } from "@harness/di";
import { AuthGate } from "@harness/ui-auth";
import { provideScope } from "@harness/ui-di";
import { WebTransportConnection } from "@harness/transport-web/client";
import { UiGatewayService } from "@harness/gateway/ui";
import { StateSyncClientService } from "@harness/state-sync";
import { UiNotificationService } from "@harness/ui-notifications";
import ConnectionStatus from "../../../packages/ui-workbench-shell/src/ConnectionStatus.vue";
import "../src/style.css";
import "virtual:uno.css";

let connection: WebTransportConnection;
const harnesses = ref([{ harnessId: "remote-test", name: "Synthetic devbox", kind: "ssh", location: "devbox.test", status: "idle", error: "" }]);
const notices = ref<string[]>([]);
export function mount(mode: "auth" | "connection") {
  connection = effectScope().run(() => new WebTransportConnection())!;
  const gateway = { harnesses, connect: async () => { harnesses.value[0]!.status = "connected"; } };
  const scope = { get(id: unknown) {
    if (id === WebTransportConnection) return connection;
    if (id === UiGatewayService) return gateway;
    if (id === UiNotificationService) return { error: (message: string) => notices.value.push(message) };
    if (id === StateSyncClientService) return { use: () => ({ catalog: ref({ defaultHarnessId: "remote-test", items: harnesses.value }) }) };
    throw new Error(`Missing fixture service: ${String(id)}`);
  } } as unknown as Scope;
  createApp({ setup() {
    provideScope(scope);
    return () => mode === "auth" ? h(AuthGate, null, () => h("p", "Authenticated")) : h(TooltipProvider, null, () => [h(ConnectionStatus), h("p", { role: "status" }, notices.value.join("\n"))]);
  } }).mount("#app");
}
export function startConnection() { return connection.connect().catch(() => {}); }
export function failHarness() { harnesses.value[0]!.status = "failed"; harnesses.value[0]!.error = "Permission denied (publickey)."; }

import { Scope } from "@harness/di";
import { AcpAgentsContract, AcpAgentsStateSyncContract } from "@harness/configured-acp-agents/contract";
import { RpcClientService, RpcServerService } from "@harness/rpc";
import { StateSyncClientService, StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { StreamClientService, StreamServerService } from "@harness/stream";
import { dispatchServerCall, dispatchServerStream, RootServerTransport, ServerTransport, TransportClient, type TransportCallOptions } from "@harness/transport";
import { provideScope } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { createApp, h, ref } from "vue";
import AcpAgentsPanel from "../../../packages/configured-acp-agents/src/ui/AcpAgentsPanel.vue";
import "virtual:uno.css";
import "../src/style.css";

const removeCalls = ref(0);
const serverScope = Scope.createRoot({ id: "server" });
serverScope.provideAll([
  [ServerTransport, RootServerTransport],
  RpcServerService,
  StreamServerService,
  StateSyncServerService,
]);

serverScope.run(() => {
 const stateSync = serverScope.get(StateSyncServerService);
 stateSync.useHandlers(AcpAgentsStateSyncContract, { revision: () => new SyncedValueHost(ref("1")) });
 const rpc = serverScope.get(RpcServerService);
 rpc.useHandlers(AcpAgentsContract, {
 list: () => [{ id: "antigravity", name: "Antigravity", command: "agy", args: [], permissionMode: "ask", revision: "1" }],
 catalog: () => [],
 quota: () => ({ groups: [{ name: "Claude Sonnet 4.5 Thinking", buckets: [{ id: "weekly", name: "Weekly", window: "Weekly rolling window", remainingPercent: 75, resetTime: null }, { id: "daily", name: "Daily", window: "Daily rolling window", remainingPercent: 50, resetTime: null }] }] }),
 save: async () => { await new Promise(() => {}); throw new Error("unreachable"); },
 reset: () => { throw new Error("unused"); },
 remove: async () => { removeCalls.value++; await new Promise(() => {}); },
 });
});

await serverScope.ready();
const rootServer = serverScope.get(ServerTransport) as RootServerTransport;

class ClientTransport extends TransportClient {
  override call(route: string, options?: TransportCallOptions) {
    return dispatchServerCall(rootServer, route, options);
  }
  override stream(route: string, options?: TransportCallOptions) {
    return dispatchServerStream(rootServer, route, options);
  }
}

const uiScope = Scope.createRoot({ id: "ui" });
uiScope.provideAll([
  [TransportClient, ClientTransport],
  RpcClientService,
  StreamClientService,
  StateSyncClientService,
  UiNotificationService,
]);

await uiScope.ready();
createApp({ setup() { provideScope(uiScope); return () => h("main", { style: "max-width:600px;padding:24px" }, [h(AcpAgentsPanel), h("output", { "aria-label": "Removal requests" }, `Removal requests: ${removeCalls.value}`)]); } }).mount("#app");

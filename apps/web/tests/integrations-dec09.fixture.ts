import { Scope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { provideScope } from "@harness/ui-di";
import { NotificationCenter, UiNotificationService } from "@harness/ui-notifications";
import { UiSettingsService } from "@harness/ui-settings";
import { createApp, h, ref } from "vue";
import McpSettingsPanel from "../../../packages/mcp/src/ui/components/McpSettingsPanel.vue";
import { UiMcpService } from "../../../packages/mcp/src/ui/service.ts";
import type { McpServerSnapshot } from "../../../packages/mcp/src/contract.ts";
import "virtual:uno.css";
import "../src/style.css";

const view = new URLSearchParams(location.search).get("view") ?? "list";
const requests: { kind: string; payload: unknown; resolve: (value: unknown) => void; reject: (error: Error) => void }[] = [];
const revision = ref("1");
let servers: McpServerSnapshot[] = [{
  id: "workspace", name: "Workspace MCP", source: "configured", readonly: false,
  transport: "http", enabled: true, status: "needs_auth", authMode: "oauth",
  authStatus: view === "pending" ? "oauth_pending" : "oauth_needed",
  url: "https://mcp.example.test", tools: [], resourcesCount: 0, promptsCount: 0, revision: "1",
}];
const saved = ref("");
let loads = 0;
function pending(kind: string, payload: unknown) {
  return new Promise((resolve, reject) => requests.push({ kind, payload, resolve, reject }));
}
const rpc = {
  list: async () => {
    if (view === "load-error" && loads++ === 0) throw new Error("MCP catalog unavailable");
    return servers;
  },
  beginOAuth: (payload: unknown) => pending("beginOAuth", payload),
  cancelOAuth: (payload: unknown) => pending("cancelOAuth", payload),
  setEnabled: (payload: unknown) => pending("setEnabled", payload),
  save: async (payload: unknown) => { saved.value = JSON.stringify(payload); return servers[0]; },
  test: async (payload: unknown) => {
    saved.value = JSON.stringify(payload);
    return { ok: true, latencyMs: 1, toolCount: 0, resourceCount: 0, promptCount: 0 };
  },
};
class FixtureRpc { use() { return rpc; } }
class FixtureStateSync { use() { return { revision }; } }
function implementation<T extends object>(Base: new (...args: any[]) => T, Fixture: new () => object) {
  return class extends (Base as new () => object) { constructor() { return new Fixture(); } } as unknown as new () => T;
}
const scope = Scope.createRoot({ id: "integrations-dec09" });
scope.provideAll([
  [RpcClientService, implementation(RpcClientService, FixtureRpc)],
  [StateSyncClientService, implementation(StateSyncClientService, FixtureStateSync)],
  UiMcpService, UiNotificationService, UiSettingsService,
]);
await scope.ready();
export function calls(kind: string) { return requests.filter(request => request.kind === kind).length; }
export function complete(kind: string, value: unknown, error?: string) {
  const request = requests.find(request => request.kind === kind)!;
  if (error) request.reject(new Error(error)); else request.resolve(value);
}
export function updateServer(patch: Partial<McpServerSnapshot>) {
  servers = [{ ...servers[0]!, ...patch }];
  revision.value = String(Number(revision.value) + 1);
}
createApp({ setup() {
  provideScope(scope);
  return () => h("main", { class: "settings-providers-only", style: "max-width:600px;padding:24px;margin:0 auto" }, [
    h(McpSettingsPanel), h(NotificationCenter),
    h("output", { "aria-label": "Submitted configuration", style: "display:block;margin-top:20px;overflow-wrap:anywhere" }, saved.value),
  ]);
} }).mount("#app");

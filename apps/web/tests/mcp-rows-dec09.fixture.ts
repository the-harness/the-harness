import { Scope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { provideScope } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSettingsService } from "@harness/ui-settings";
import { createApp, h, ref } from "vue";
import McpSettingsPanel from "../../../packages/mcp/src/ui/components/McpSettingsPanel.vue";
import { UiMcpService } from "../../../packages/mcp/src/ui/service.ts";
import type { McpServerSnapshot } from "../../../packages/mcp/src/contract.ts";
import "virtual:uno.css";
import "../src/style.css";

const servers: McpServerSnapshot[] = [{
  id: "workspace", name: "Workspace MCP", source: "configured", readonly: false,
  transport: "http", enabled: true, status: "needs_auth", authMode: "oauth",
  authStatus: "oauth_needed", url: "https://mcp.example.test", tools: [],
  resourcesCount: 0, promptsCount: 0, revision: "1",
}];
class FixtureRpc {
  use() { return { list: async () => servers }; }
}
class FixtureStateSync {
  use() { return { revision: ref("1") }; }
}
function implementation<T extends object>(Base: new (...args: any[]) => T, Fixture: new () => object) {
  return class extends (Base as new () => object) {
    constructor() { return new Fixture(); }
  } as unknown as new () => T;
}
const scope = Scope.createRoot({ id: "mcp-rows-dec09" });
scope.provideAll([
  [RpcClientService, implementation(RpcClientService, FixtureRpc)],
  [StateSyncClientService, implementation(StateSyncClientService, FixtureStateSync)],
  UiMcpService, UiNotificationService, UiSettingsService,
]);
await scope.ready();
createApp({ setup() {
  provideScope(scope);
  return () => h("main", { class: "settings-providers-only", style: "max-width:600px;padding:24px;margin:0 auto" }, [
    h(McpSettingsPanel),
  ]);
} }).mount("#app");

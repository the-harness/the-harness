import { Scope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { UiExtensionClient } from "@harness/extensions/ui";
import type { ExtensionInfo } from "@harness/extensions/types";
import { provideScope } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSettingsService } from "@harness/ui-settings";
import { UiExtensionsService } from "@harness/ui-extensions";
import { TabContext, UiTabsService } from "@harness/ui-workbench";
import { createApp, h, ref, shallowRef } from "vue";
import { UiMcpService } from "../../../packages/mcp/src/ui/service.ts";
import McpSettingsPanel from "../../../packages/mcp/src/ui/components/McpSettingsPanel.vue";
import AcpAgentsPanel from "../../../packages/configured-acp-agents/src/ui/AcpAgentsPanel.vue";
import AcpAgentEditor from "../../../packages/configured-acp-agents/src/ui/AcpAgentEditor.vue";
import KimiMarketplaceSection from "../../../packages/kimi-plugins/src/ui/KimiMarketplaceSection.vue";
import KimiMarketplaceDetails from "../../../packages/kimi-plugins/src/ui/KimiMarketplaceDetails.vue";
import KimiMarketplaceSettings from "../../../packages/kimi-plugins/src/ui/KimiMarketplaceSettings.vue";
import KimiPluginDetails from "../../../packages/kimi-plugins/src/ui/KimiPluginDetails.vue";
import { KimiPluginSource } from "../../../packages/kimi-plugins/src/types.ts";
import "virtual:uno.css";
import "../src/style.css";

const view = new URLSearchParams(location.search).get("view") ?? "mcp";
const failures = ref(0);
const saved = ref("");
const revision = ref("1");
const marketplaceConfig = ref({ marketplaceUrl: "https://first.example.test", autoUpdate: true });
const plugins = shallowRef([]);
const marketplace = ["alpha", "beta"].map((id) => ({ id, displayName: `${id} extension`, source: `https://example.test/${id}`, version: "1" }));
const requests: { kind: string; payload?: unknown; resolve: (value: unknown) => void; reject: (reason: Error) => void }[] = [];
function pending(kind: string, payload?: unknown) {
  return new Promise((resolve, reject) => requests.push({ kind, payload, resolve, reject }));
}
let acpLoads = 0;
let marketplaceLoads = 0;
const rpc = {
  list: () => {
    acpLoads++;
    if (view === "acp-error" && acpLoads === 1) throw new Error("Agent catalog unavailable");
    if (view === "acp-race" && acpLoads > 1) return pending("acp-list");
    return [{ id: "custom", name: "Custom agent", command: "agent", args: [], permissionMode: "ask", revision: "1" }];
  },
  catalog: () => [],
  listMarketplace: () => {
    marketplaceLoads++;
    if (marketplaceLoads === 1) return Promise.resolve(marketplace);
    return pending("marketplace");
  },
  setMarketplaceConfig: (payload: unknown) => pending("config", payload),
  setMcpEnabled: (payload: unknown) => pending("toggle-mcp", payload),
};
class FixtureRpc { use() { return rpc; } }
class FixtureStateSync { use() { return { revision }; } }
class FixturePluginClient {
  rpc = { use: () => rpc };
  stateSync = { use: () => ({ marketplaceConfig, summaries: ref({ audit: { id: "audit", commandNames: [], agentNames: [], hooksCount: 0, hasSystemPrompt: false, mcpServers: [{ name: view === "capabilities-long" ? "server-".repeat(35) : "tools", transport: "stdio", enabled: true }] } }) }) };
}
class FixtureExtensions {
  extensions = plugins;
  install(source: unknown) { return pending("install", source); }
  async perform(action: () => Promise<void>) { try { await action(); } catch { failures.value++; } }
  isOpen() { return false; }
}
class FixtureTabs { groups = ref([]); open() {} }
class FixtureTabContext { descriptor = { entryId: "alpha", displayName: "alpha extension" }; }
class FixtureMcp {
  servers = ref([{ id: "fixture", name: view === "mcp-long" ? "MCP-".repeat(50) : "Fixture MCP", transport: "stdio", source: "configured", readonly: false, command: "node", args: [], enabled: true, status: "connected", revision: "1", resourcesCount: 0, promptsCount: 0, tools: [{ rawName: "long_tool_".repeat(30), qualifiedName: "tool", description: "Tool description ".repeat(30) }] }]);
  loading = ref(false);
  loaded = ref(true);
  error = ref("");
  busyIds = ref(new Set());
  refresh() {}
  save(payload: unknown) { return pending("mcp-save", payload); }
  remove() { return pending("mcp-remove"); }
}
const scope = Scope.createRoot({ id: "integrations-round4" });
function implementation<T extends object>(Base: new (...args: any[]) => T, Fixture: new () => object) {
  return class extends (Base as new () => object) {
    constructor() { return new Fixture(); }
  } as unknown as new () => T;
}
scope.provideAll([
  [RpcClientService, implementation(RpcClientService, FixtureRpc)],
  [StateSyncClientService, implementation(StateSyncClientService, FixtureStateSync)],
  [UiExtensionClient, implementation(UiExtensionClient, FixturePluginClient)],
  [UiExtensionsService, implementation(UiExtensionsService, FixtureExtensions)],
  [UiTabsService, implementation(UiTabsService, FixtureTabs)],
  [TabContext, implementation(TabContext, FixtureTabContext)],
  [UiMcpService, implementation(UiMcpService, FixtureMcp)],
  UiNotificationService,
  UiSettingsService,
]);
await scope.ready();

export function callCount(kind: string) { return requests.filter((request) => request.kind === kind).length; }
export function complete(kind: string, index: number, value: unknown, error?: string) {
  const request = requests.filter((request) => request.kind === kind)[index];
  if (error) request.reject(new Error(error));
  else request.resolve(value);
}
export function changeMarketplaceUrl() { marketplaceConfig.value = { ...marketplaceConfig.value, marketplaceUrl: `https://next-${Date.now()}.example.test` }; }
export function refreshAcp() { revision.value = String(Number(revision.value) + 1); }
export function counts() { return { acpLoads, marketplaceLoads }; }

const plugin: ExtensionInfo = { id: "kimi:audit", name: "Audit", source: KimiPluginSource.create({ location: "https://example.test/audit" }), version: "1", enabled: true, state: "enabled" };
createApp({ setup() {
  provideScope(scope);
  return () => h("main", { style: `max-width:${view === "mcp-long" || view === "capabilities-long" ? "280" : "600"}px;padding:16px;margin:0 auto` }, [
    view.startsWith("mcp") ? h(McpSettingsPanel)
      : view === "acp-error" || view === "acp-race" ? h(AcpAgentsPanel)
        : view === "acp-env" ? h(AcpAgentEditor, { agent: { id: "custom", name: "Custom agent", command: "agent", args: [], env: { CERT: "first line\nsecond line" }, permissionMode: "ask", revision: "1" }, onSave: (payload: unknown) => saved.value = JSON.stringify(payload) })
          : view === "settings" ? h(KimiMarketplaceSettings)
            : view.startsWith("capabilities") ? h(KimiPluginDetails, { extension: plugin })
              : view === "marketplace-details" ? h(KimiMarketplaceDetails)
                : h(KimiMarketplaceSection, { query: "" }),
    h("output", { "aria-label": "Saved configuration" }, saved.value),
    h("output", { "aria-label": "Failed actions" }, String(failures.value)),
  ]);
} }).mount("#app");

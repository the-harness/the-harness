import { Scope } from "@harness/di";
import { UiExtensionClient } from "@harness/extensions/ui";
import type { ExtensionInfo } from "@harness/extensions/types";
import { provideScope } from "@harness/ui-di";
import { UiExtensionsService } from "@harness/ui-extensions";
import { UiNotificationService } from "@harness/ui-notifications";
import { createApp, h, ref } from "vue";
import AcpAgentEditor from "../../../packages/configured-acp-agents/src/ui/AcpAgentEditor.vue";
import KimiMarketplaceSettings from "../../../packages/kimi-plugins/src/ui/KimiMarketplaceSettings.vue";
import KimiPluginDetails from "../../../packages/kimi-plugins/src/ui/KimiPluginDetails.vue";
import { KimiPluginSource } from "../../../packages/kimi-plugins/src/types.ts";
import McpServerEditor from "../../../packages/mcp/src/ui/components/McpServerEditor.vue";
import { UiMcpService } from "../../../packages/mcp/src/ui/service.ts";
import "virtual:uno.css";
import "../src/style.css";

const view = new URLSearchParams(location.search).get("view") ?? "settings";
const requests = ref<{ kind: string; payload: unknown }[]>([]);
const pending: { resolve: (value?: unknown) => void; reject: (error: Error) => void }[] = [];
const marketplaceConfig = ref({ marketplaceUrl: "https://catalog.example.test", autoUpdate: true });
const rpc = {
  setMarketplaceConfig(payload: unknown) {
    requests.value.push({ kind: "config", payload });
    return new Promise((resolve, reject) => pending.push({ resolve, reject }));
  },
};
class FixturePluginClient {
  rpc = { use: () => rpc };
  stateSync = { use: () => ({ marketplaceConfig, summaries: ref({ audit: {
    id: "audit", commandNames: [], agentNames: [], hooksCount: 0, hasSystemPrompt: false,
    mcpServers: [{ name: "workspace_tools_".repeat(18), transport: "stdio", enabled: true }],
  } }) }) };
}
class FixtureExtensions {}
class FixtureMcp {
  async save(payload: unknown) { requests.value.push({ kind: "save", payload }); return payload; }
  async test(payload: unknown) {
    requests.value.push({ kind: "test", payload });
    return { ok: true, latencyMs: 1, toolCount: 0, resourceCount: 0, promptCount: 0 };
  }
}
function implementation<T extends object>(Base: new (...args: any[]) => T, Fixture: new () => object) {
  return class extends (Base as new () => object) {
    constructor() { return new Fixture(); }
  } as unknown as new () => T;
}
const scope = Scope.createRoot({ id: "integrations-next" });
scope.provideAll([
  [UiExtensionClient, implementation(UiExtensionClient, FixturePluginClient)],
  [UiExtensionsService, implementation(UiExtensionsService, FixtureExtensions)],
  [UiMcpService, implementation(UiMcpService, FixtureMcp)],
  UiNotificationService,
]);
await scope.ready();

export function calls() { return requests.value; }
export function complete(index: number, error?: string) {
  if (error) pending[index]!.reject(new Error(error));
  else pending[index]!.resolve();
}

const plugin: ExtensionInfo = { id: "kimi:audit", name: "Audit", source: KimiPluginSource.create({ location: "https://example.test/audit" }), version: "1", enabled: true, state: "enabled" };
createApp({ setup() {
  provideScope(scope);
  return () => h("main", { style: `max-width:${view === "capabilities" ? "280" : view === "settings" ? "900" : "600"}px;padding:16px;margin:0 auto` }, [
    view === "settings" ? h(KimiMarketplaceSettings)
      : view === "capabilities" ? h(KimiPluginDetails, { extension: plugin })
        : view === "acp" ? h(AcpAgentEditor, { agent: { id: "custom", name: "Custom agent", command: "agent", args: [], env: { TOKEN: "last value" }, permissionMode: "ask", revision: "1" } })
          : h(McpServerEditor),
    h("output", { style: "display:block;overflow-wrap:anywhere;margin-top:24px", "aria-label": "Requests" }, JSON.stringify(requests.value)),
  ]);
} }).mount("#app");

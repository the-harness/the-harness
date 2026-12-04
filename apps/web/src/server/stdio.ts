import { fileURLToPath } from "node:url";
import { serveStdioRuntime } from "@harness/harness-stdio";
import { RemoteHostLlmBridgeService } from "@harness/remote-llm-bridge";
import { RootServerTransport, ServerTransport } from "@harness/transport";
import { createServerScope } from "./scope.ts";

const scope = createServerScope({
  deepSeekApiKey: process.env.DEEPSEEK_API_KEY,
  extensionHostWorkerPath: fileURLToPath(new URL("./extension-host.mjs", import.meta.url)),
  loadWebPluginEntry: async () => {
    throw new Error("Web plugin bundling is unavailable in stdio mode");
  },
});

const transport = scope.get(ServerTransport) as RootServerTransport;
const stop = serveStdioRuntime(transport, undefined, undefined, {
  onReverseTransport: (reverseTransport) => {
    scope.run(() => new RemoteHostLlmBridgeService(reverseTransport));
  },
});

const shutdown = () => {
  stop();
  scope.dispose();
};

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

import { fileURLToPath } from "node:url";
import { RemoteHostLlmBridgeService } from "@harness/remote-llm-bridge";
import { ServerTransport } from "@harness/transport";
import { StdioTransportServer } from "@harness/transport-stdio/server";
import { applyDefaultInstalledDataDir, registerVersionPid } from "./database.ts";
import { createServerScope } from "./scope.ts";

export async function startStdioServer(): Promise<void> {
  applyDefaultInstalledDataDir(import.meta.url);
  const scope = createServerScope({
    deepSeekApiKey: process.env.DEEPSEEK_API_KEY,
    extensionHostWorkerPath: fileURLToPath(new URL("./extension-host.mjs", import.meta.url)),
  });
  await scope.ready();

  const transport = scope.get(ServerTransport);
  const server = new StdioTransportServer({ serverTransport: transport });
  scope.run(() => new RemoteHostLlmBridgeService(server.reverseClient));

  const shutdown = () => {
    server.dispose();
    scope.dispose();
  };

  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

if (import.meta.main) {
  const unregisterPid = registerVersionPid(import.meta.url);
  process.once("exit", unregisterPid);
  void startStdioServer();
}

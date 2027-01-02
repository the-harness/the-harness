import { fileURLToPath } from "node:url";
import { RemoteHostLlmBridgeService } from "@harness/remote-llm-bridge";
import { ServerTransport } from "@harness/transport";
import { StdioTransportServer } from "@harness/transport-stdio/server";
import { applyDefaultInstalledDataDir, registerVersionPid } from "./installed.ts";
import { createServerScope } from "./scope.ts";

export async function startStdioServer(): Promise<void> {
  applyDefaultInstalledDataDir();
  const scope = createServerScope({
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
  registerVersionPid();
  void startStdioServer();
}

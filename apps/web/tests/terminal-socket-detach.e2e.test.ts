import { createRootScope } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { StreamServerService } from "@harness/stream";
import { TerminalService } from "@harness/terminal";
import { useTerminalHandlers } from "@harness/terminal/handlers";
import { RootServerTransport, ServerTransport } from "@harness/transport";
import { expect, it, vi } from "vite-plus/test";

it("does not subscribe a cancelled stream to terminal output", async () => {
  const scope = createRootScope();
  try {
    scope.provideAll([
      [ServerTransport, RootServerTransport],
      RpcServerService,
      StreamServerService,
      TerminalService,
    ]);
    scope.setup(useTerminalHandlers);
    const attach = vi.spyOn(scope.get(TerminalService), "attach");
    const server = scope.get(ServerTransport) as RootServerTransport;
    const events = server.handleStream(
      [],
      "/stream/terminal.events",
      { id: "terminal-id" },
      AbortSignal.abort(),
    );
    for await (const event of events) throw new Error("Unexpected terminal event: " + event);
    expect(attach).not.toHaveBeenCalled();
  } finally {
    scope.dispose();
  }
});

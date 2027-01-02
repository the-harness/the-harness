import { expect, it } from "vite-plus/test";
import type { TransportCallOptions } from "../../packages/transport/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as rpc from "../../packages/rpc/src/index.ts";
import * as stream from "../../packages/stream/src/index.ts";
import * as ui from "../../packages/terminal/src/ui/index.ts";
import * as transport from "../../packages/transport/src/index.ts";
it("clears loading and aborts pending list and default creation requests when disposed", async () => {
  const signals: Array<{ route: string; signal: AbortSignal | undefined }> = [];
  class PendingTransport extends transport.TransportClient {
    async *stream(): AsyncIterable<string> {}
    call(route: string, options?: TransportCallOptions) {
      signals.push({ route, signal: options?.signal });
      return new Promise<never>(() => {});
    }
  }

  const scope = di.Scope.createRoot();
  try {
    scope.provide(transport.TransportClient, PendingTransport);
    scope.provideAll([rpc.RpcClientService, stream.StreamClientService, ui.UiTerminalService]);
    await scope.ready();

    const terminal = scope.get(ui.UiTerminalService);
    void terminal.refresh();
    void terminal.ensureDefaultTerminal();
    expect(terminal.loading.value).toBe(true);
    expect(signals.map((entry) => entry.route)).toEqual([
      "rpc:terminal.list",
      "rpc:terminal.ensureDefault",
    ]);

    scope.dispose();

    expect(terminal.loading.value).toBe(false);
    expect(signals.every((entry) => entry.signal?.aborted === true)).toBe(true);
  } finally {
    if (!scope.isDisposed) scope.dispose();
  }
}, 30_000);

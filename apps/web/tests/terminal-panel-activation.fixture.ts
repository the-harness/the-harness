import { Scope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StreamClientService } from "@harness/stream";
import { TransportClient } from "@harness/transport";
import { provideScope } from "@harness/ui-di";
import { TerminalPanel, UiTerminalService } from "@harness/terminal/ui";
import { createApp, h, watch } from "vue";

export async function observePanelActivation() {
  const scope = Scope.createRoot();
  const inventory = Promise.withResolvers<void>();
  let created = 0;
  class InventoryTransport extends TransportClient {
    async call(path: string) {
      if (path === "rpc:terminal.create" || path === "rpc:terminal.ensureDefault") {
        created += 1;
        throw new Error("Fixture rejects creation");
      }
      await inventory.promise;
      return JSON.stringify([]);
    }

    async *stream(): AsyncIterable<string> {}
  }
  scope.provide(TransportClient, InventoryTransport);
  scope.provideAll([RpcClientService, StreamClientService, UiTerminalService]);
  const terminal = scope.get(UiTerminalService);

  function mountPanel() {
    const app = createApp({
      setup() {
        provideScope(scope);
        return () => h(TerminalPanel);
      },
    });
    app.mount(document.createElement("div"));
    return app;
  }

  async function waitForLoading(expected: boolean) {
    if (terminal.loading.value === expected) return;
    await scope.run(
      () =>
        new Promise<void>((resolve) => {
          const stop = watch(
            terminal.loading,
            (loading) => {
              if (loading !== expected) return;
              stop();
              resolve();
            },
            { flush: "sync" },
          );
        }),
    );
    // Let the mounted callback resume after refresh has updated loading.
    await Promise.resolve();
  }

  let panel: ReturnType<typeof mountPanel> | undefined;
  try {
    panel = mountPanel();
    await waitForLoading(true);
    const inventoryPending = terminal.loading.value;
    const firstInventory = waitForLoading(false);
    panel.unmount();
    panel = undefined;
    inventory.resolve();
    await firstInventory;
    const afterUnmount = created;

    const inventoryStarted = waitForLoading(true);
    panel = mountPanel();
    await inventoryStarted;
    await waitForLoading(false);
    return { inventoryPending, afterUnmount, afterRemount: created };
  } finally {
    panel?.unmount();
    scope.dispose();
  }
}

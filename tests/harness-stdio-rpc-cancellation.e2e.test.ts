import { expect, it } from "vite-plus/test";
import { StdioHarnessService } from "../packages/harness-stdio/src/index.ts";

it("forwards RPC cancellation to the stdio worker call", async () => {
  const runtimeServer = new URL("../packages/harness-stdio/src/index.ts", import.meta.url).href;
  const transportPkg = new URL("../packages/transport/src/index.ts", import.meta.url).href;
  const childScript = `
    import { effectScope } from "reactivity";
    import { serveStdioRuntime } from ${JSON.stringify(runtimeServer)};
    import { RootServerTransport } from ${JSON.stringify(transportPkg)};
    let started = Promise.withResolvers();
    const counts = { started: 0, aborted: 0 };
    const transport = new RootServerTransport();
    effectScope(true).run(() => {
      transport.useCall("wait", async (_body, signal) => {
        counts.started += 1;
        started.resolve();
        await new Promise((resolve) => {
          signal.addEventListener("abort", () => {
            counts.aborted += 1;
            resolve();
          }, { once: true });
        });
        return "late";
      });
      transport.useCall("started", async () => {
        await started.promise;
        started = Promise.withResolvers();
        return counts;
      });
      transport.useCall("counts", () => counts);
    });
    serveStdioRuntime(transport);
  `;
  const service = new StdioHarnessService({
    meta: { harnessId: "worker", name: "Worker", kind: "worker" },
    command: process.execPath,
    args: ["--input-type=module", "-e", childScript],
  });
  try {
    const runtime = await service.resolveRuntime();
    const call = (route: string) => runtime.call(route);
    const reason = new Error("caller canceled");
    await expect(runtime.call("wait", { signal: AbortSignal.abort(reason) })).rejects.toBe(
      reason,
    );

    const controller = new AbortController();
    const waiting = runtime.call("wait", { signal: controller.signal });
    await expect(call("started")).resolves.toEqual({ started: 1, aborted: 0 });
    controller.abort(reason);
    await expect(waiting).rejects.toBe(reason);
    await expect(call("counts")).resolves.toEqual({ started: 1, aborted: 1 });
  } finally {
    service.dispose();
  }
});

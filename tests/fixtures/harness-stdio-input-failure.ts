import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { effectScope } from "reactivity";
import { StdioHarnessService, serveStdioRuntime } from "../../packages/harness-stdio/src/index.ts";
import { RootServerTransport } from "../../packages/transport/src/index.ts";

if (process.argv.includes("--worker")) {
  const transport = new RootServerTransport();
  effectScope(true).run(() => {
    for (const route of ["first", "recovered"]) {
      transport.useCall(route, () => JSON.stringify({ path: `/rpc/${route}`, pid: process.pid }));
    }
    transport.useCall("closed", () => {
      process.stdin.destroy();
      return new Promise<never>(() => {});
    });
    transport.useStream("/closed", async function* () {
      await new Promise<never>(() => {});
    });
  });
  serveStdioRuntime(transport);
} else {
  const service = new StdioHarnessService({
    meta: { harnessId: "stdin-worker", name: "Stdin Worker", kind: "worker" },
    command: process.execPath,
    args: [fileURLToPath(import.meta.url), "--worker"],
  });

  try {
    const runtime = await service.resolveRuntime();
    const signal = new AbortController().signal;
    const first = JSON.parse((await runtime.call("first", { signal })) as string);
    assert.equal(first.path, "/rpc/first");
    console.log("initial worker replied");

    const rpc = runtime.call("closed", { signal });
    const stream = runtime.stream("/closed", { signal });
    await Promise.all([
      assert.rejects(rpc),
      assert.rejects(stream[Symbol.asyncIterator]().next()),
    ]);
    console.log("request and stream rejected");

    const recovered = JSON.parse(
      (await runtime.call("recovered", { signal })) as string,
    );
    assert.equal(recovered.path, "/rpc/recovered");
    assert.notEqual(recovered.pid, first.pid);
    console.log("replacement worker replied");
  } finally {
    service.dispose();
  }
}

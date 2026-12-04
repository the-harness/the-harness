import { expect, it } from "vite-plus/test";
import { StdioHarnessService } from "../packages/harness-stdio/src/index.ts";

it("receives a worker response after the worker writes diagnostics beyond the pipe capacity", async () => {
  const server = new URL("../packages/harness-stdio/src/server.ts", import.meta.url).href;
  const childScript = `
    import { serveStdioRuntime } from ${JSON.stringify(server)};
    serveStdioRuntime({
      async handleCall(_scope, _route, raw) {
        const size = Number(raw);
        await new Promise((resolve, reject) => {
          process.stderr.write(Buffer.alloc(size, 120), (error) =>
            error ? reject(error) : resolve(),
          );
        });
        return String(size);
      },
      async *handleStream() {},
    });
  `;
  const service = new StdioHarnessService({
    meta: { harnessId: "diagnostic-worker", name: "Diagnostic Worker", kind: "worker" },
    command: process.execPath,
    args: ["--input-type=module", "-e", childScript],
  });
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    const runtime = await service.resolveRuntime();
    const size = 4 * 1024 * 1024;
    const timeout = new Promise<never>((_, reject) => {
      deadline = setTimeout(
        () => reject(new Error("Worker did not answer after writing stderr")),
        3000,
      );
    });

    await expect(
      Promise.race([
        runtime.handleCall([], "diagnose", String(size), new AbortController().signal),
        timeout,
      ]),
    ).resolves.toBe(String(size));
  } finally {
    clearTimeout(deadline);
    service.dispose();
  }
});

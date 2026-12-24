import { expect, it } from "vite-plus/test";
import { TerminalService } from "../../packages/terminal/src/index.ts";

it("shares default PTY creation, keeps explicit creation independent, and retries a failed default", async () => {
  const service = new TerminalService();
  try {
    const [first, second, explicit] = await Promise.all([
      service.ensureDefault(), service.ensureDefault(),
      service.create({ shell: "/bin/sh", args: ["-c", "sleep 30"] }),
    ]);
    expect(first.id).toBe(second.id);
    expect(explicit.id).not.toBe(first.id);
    expect(service.list()).toHaveLength(2);
  } finally { service.dispose(); }

  class RetryTerminal extends TerminalService {
    attempts = 0;
    override create() {
      if (++this.attempts === 1) return Promise.reject(new Error("spawn failed"));
      return super.create({ shell: "/bin/sh", args: ["-c", "sleep 30"] });
    }
  }
  const retry = new RetryTerminal();
  try {
    await expect(retry.ensureDefault()).rejects.toThrow("spawn failed");
    const created = await retry.ensureDefault();
    expect(retry.get(created.id)).toBeDefined();
    expect(retry.attempts).toBe(2);
  } finally { retry.dispose(); }
});

it("cannot spawn after disposal while PTY loading is pending", async () => {
  const service = new TerminalService();
  const pending = service.ensureDefault();
  service.dispose();
  await expect(pending).rejects.toThrow("disposed");
  expect(service.list()).toEqual([]);
});

it("separate workbench services share a backend default request and keep explicit PTYs", async () => {
  const { createHarnessModules } = await import("../helpers/harness-modules.ts");
  const harness = await createHarnessModules();
  const di = await harness.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts");
  const backend = await harness.load<typeof import("../../packages/terminal/src/index.ts")>("/packages/terminal/src/index.ts");
  const ui = await harness.load<typeof import("../../packages/terminal/src/ui/index.ts")>("/packages/terminal/src/ui/index.ts");
  const rpc = await harness.load<typeof import("../../packages/rpc/src/index.ts")>("/packages/rpc/src/index.ts");
  const stream = await harness.load<typeof import("../../packages/stream/src/index.ts")>("/packages/stream/src/index.ts");
  const transport = await harness.load<typeof import("../../packages/transport/src/index.ts")>("/packages/transport/src/index.ts");
  const service = new backend.TerminalService();
  class BackendTransport extends transport.TransportClient {
    async *stream(): AsyncIterable<string> {}
    async call(route: string, options?: import("../../packages/transport/src/index.ts").TransportCallOptions) {
      if (route === "rpc:terminal.ensureDefault") return JSON.stringify(await service.ensureDefault());
      if (route === "rpc:terminal.create") return JSON.stringify(await service.create(JSON.parse(options!.body as string)));
      throw new Error("Unexpected request: " + route);
    }
  }
  const scopes = [di.createRootScope(), di.createRootScope()];
  try {
    for (const scope of scopes) {
      scope.provide(transport.TransportClient, BackendTransport);
      scope.provideAll([rpc.RpcClientService, stream.StreamClientService, ui.UiTerminalService]);
      await scope.ready();
    }
    const [first, second] = scopes.map((scope) => scope.get(ui.UiTerminalService));
    await Promise.all([first!.ensureDefaultTerminal(), second!.ensureDefaultTerminal()]);
    expect(first!.activeId.value).toBe(second!.activeId.value);
    expect(service.list()).toHaveLength(1);
    await first!.create({ shell: "/bin/sh", args: ["-c", "sleep 30"] });
    expect(service.list()).toHaveLength(2);
  } finally {
    for (const scope of scopes) scope.dispose();
    service.dispose();
    await harness.close();
  }
}, 30_000);

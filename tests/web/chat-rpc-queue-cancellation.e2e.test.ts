import { expect, it, vi } from "vite-plus/test";
import { brand } from "@harness/brand";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { createOwnerMeta } from "../helpers/access.ts";

it("skips canceled chat RPCs waiting behind an admitted call", async () => {
  const modules = await createHarnessModules();
  const ownerMeta = await createOwnerMeta(modules.load);
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);
  try {
    const [web, sessionStatus, transport] = await Promise.all([
      modules.load<typeof import("../../apps/web/src/server/scope.ts")>(
        "/apps/web/src/server/scope.ts",
      ),
      modules.load<typeof import("../../packages/session-status/src/index.ts")>(
        "/packages/session-status/src/index.ts",
      ),
      modules.load<typeof import("../../packages/transport/src/index.ts")>(
        "/packages/transport/src/index.ts",
      ),
    ]);
    const { SessionManager } = await modules.load<
      typeof import("../../packages/session-manager/src/index.ts")
    >("/packages/session-manager/src/index.ts");
    const root = web.createServerScope();
    const started = Promise.withResolvers<void>();
    const complete = Promise.withResolvers<void>();
    try {
      const sessionId = brand<SessionId>("queued-chat-rpc");
      await root.get(SessionManager).create({ id: sessionId, workspaceId: "default" });
      const status = root
        .get(SessionManager)
        .sessions.get(sessionId)
        ?.scope!.get(sessionStatus.SessionStatusService);
      const setStatus = status.set.bind(status);
      const acknowledged = vi
        .spyOn(status, "set")
        .mockImplementationOnce(async (next: any) => {
          started.resolve();
          await complete.promise;
          return setStatus(next);
        });
      const rpcServer = serverCalls(root.get(transport.ServerTransport), ownerMeta);
      const call = (signal: AbortSignal) =>
        rpcServer.handleCall("session-status.acknowledge", [], { sessionId }, signal);

      const admitted = new AbortController();
      const first = call(admitted.signal);
      await started.promise;

      const waiting = new AbortController();
      const outcomes = Promise.allSettled([first, call(waiting.signal), call(waiting.signal)]);
      admitted.abort();
      waiting.abort();
      complete.resolve();

      expect(await outcomes).toEqual([
        { status: "fulfilled", value: undefined },
        { status: "rejected", reason: waiting.signal.reason },
        { status: "rejected", reason: waiting.signal.reason },
      ]);
      expect(acknowledged).toHaveBeenCalledOnce();

      await call(new AbortController().signal);
      expect(acknowledged).toHaveBeenCalledTimes(2);
    } finally {
      complete.resolve();
      root.dispose();
    }
  } finally {
    vi.unstubAllEnvs();
    await modules.close();
  }
});

import { expect, it, vi } from "vite-plus/test";
import { brand } from "@harness/brand";
import * as web from "../../apps/web/src/server/scope.ts";
import { SessionManager } from "../../packages/session-manager/src/index.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import * as sessionStatus from "../../packages/session-status/src/index.ts";
import * as transport from "../../packages/transport/src/index.ts";
import { ownerMeta } from "../helpers/access.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

it("skips canceled chat RPCs waiting behind an admitted call", async () => {
  stubServerEnv();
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
    const rpcServer = serverCalls(root.get(transport.ServerTransport), ownerMeta());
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
});

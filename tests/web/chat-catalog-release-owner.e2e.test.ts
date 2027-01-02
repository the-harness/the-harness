import { expect, it } from "vite-plus/test";
import { brand } from "@harness/brand";
import * as web from "../../apps/web/src/server/scope.ts";
import * as chat from "../../packages/chat-control/src/index.ts";
import * as sessions from "../../packages/session-manager/src/index.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
import * as transport from "../../packages/transport/src/index.ts";
import { ownerMeta } from "../helpers/access.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

it("releases only the scopes of the sessions removed from the catalog", async () => {
  stubServerEnv();
  const root = web.createServerScope();
  await root.ready();
  const database = root.get(sqlite.SqliteService);
  try {
    const server = serverCalls(root.get(transport.ServerTransport), ownerMeta());
    const manager = root.get(sessions.SessionManager);
    const sid = (id: string) => brand<SessionId>(id);
    const create = (id: string) =>
      server.handleCall("sessions.create", [], { id, workspaceId: "default" });
    const remove = (id: string) => server.handleCall("sessions.remove", [], { id });
    const draft = (id: string) => {
      const scope = manager.sessions.get(sid(id))?.scope!;
      scope.get(chat.ChatControlService);
      return scope;
    };

    await create("first");
    const first = draft("first");
    let nested: Promise<unknown> | undefined;
    first.onDispose(() => {
      nested = create("added-during-release");
    });
    await remove("first");
    await nested;
    expect(first.isDisposed).toBe(true);
    const added = draft("added-during-release");
    expect(added.isDisposed).toBe(false);
    await remove("added-during-release");
    expect(added.isDisposed).toBe(true);
    expect(manager.sessions.get(sid("added-during-release"))?.scope).toBeUndefined();

    await Promise.all(["trigger", "kept", "renewed"].map(create));
    const trigger = draft("trigger");
    const kept = draft("kept");
    const renewed = draft("renewed");
    let replacement: typeof renewed | undefined;
    trigger.onDispose(() => {
      manager.remove(sid("renewed"));
      void manager.create({ id: sid("renewed"), draft: true });
      replacement = draft("renewed");
    });
    await remove("trigger");
    expect(kept.isDisposed).toBe(false);
    expect(renewed.isDisposed).toBe(true);
    expect(replacement).toBeDefined();
    expect(manager.sessions.get(sid("renewed"))?.scope).toBe(replacement);

    await remove("renewed");
    await remove("kept");
    expect(kept.isDisposed).toBe(true);
    expect(replacement?.isDisposed).toBe(true);
    await database.flush();
    expect(await database.read("SELECT id FROM session_catalog")).toEqual([]);
  } finally {
    root.dispose();
    await database.close();
  }
});

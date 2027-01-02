import { expect, it } from "vite-plus/test";
import { brand } from "@harness/brand";
import * as web from "../../apps/web/src/server/scope.ts";
import * as sessions from "../../packages/session-manager/src/index.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import * as slash from "../../packages/slash-commands/src/index.ts";
import * as transport from "../../packages/transport/src/index.ts";
import { ownerMeta } from "../helpers/access.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

it("updates an open slash-command stream when an extension is registered and removed", async () => {
  stubServerEnv({ HARNESS_MOCK_LLM: "1" });
  const root = web.createServerScope();
  const abort = new AbortController();
  try {
    const sessionId = brand<SessionId>("slash-command-registration");
    await root.get(sessions.SessionManager).create({ id: sessionId, workspaceId: "fixture" });
    const session = root.get(sessions.SessionManager).sessions.get(sessionId)?.scope!;
    const registry = session.get(slash.SlashCommandRegistry);
    const stream = serverCalls(root.get(transport.ServerTransport), ownerMeta())
      .handleStream("/stream/state-sync:slash-commands.commands", [sessionId], undefined, abort.signal)
      [Symbol.asyncIterator]();
    const initial = await stream.next();
    expect(initial.value).toMatchObject({
      type: "snapshot",
      snapshot: { value: expect.any(Array) },
    });

    const extension = session.createChild();
    const command = slash.BuiltinSlashCommand.create({
      name: "extension-command",
      description: "A command provided by an extension",
    });
    extension.run(() => registry.hooks.collect.use((_, next) => [...next(), command]));
    expect(await stream.next()).toMatchObject({
      done: false,
      value: {
        type: "frame",
        frame: { value: expect.arrayContaining([expect.objectContaining({ name: command.name })]) },
      },
    });

    extension.dispose();
    const afterDispose = await stream.next();
    expect(afterDispose).toMatchObject({
      done: false,
      value: { type: "frame", frame: { type: "value" } },
    });
    const initialCommands = (initial.value as { snapshot: { value: unknown } }).snapshot.value;
    const afterCommands = (afterDispose.value as { frame: { value: unknown } }).frame.value;
    expect(afterCommands).not.toContainEqual(expect.objectContaining({ name: command.name }));
    expect(JSON.parse(JSON.stringify(afterCommands))).toEqual(JSON.parse(JSON.stringify(initialCommands)));
    abort.abort();
    await stream.return?.();
  } finally {
    abort.abort();
    root.dispose();
  }
});

import { expect, it, vi } from "vite-plus/test";
import { brand } from "@harness/brand";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { createOwnerMeta } from "../helpers/access.ts";

it("updates an open slash-command stream when an extension is registered and removed", async () => {
  const modules = await createHarnessModules();
  const ownerMeta = await createOwnerMeta(modules.load);
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("HARNESS_MOCK_LLM", "1");
  try {
    const [web, sessions, slash, transport] = await Promise.all([
      modules.load<typeof import("../../apps/web/src/server/scope.ts")>("/apps/web/src/server/scope.ts"),
      modules.load<typeof import("../../packages/session-manager/src/index.ts")>("/packages/session-manager/src/index.ts"),
      modules.load<typeof import("../../packages/slash-commands/src/index.ts")>("/packages/slash-commands/src/index.ts"),
      modules.load<typeof import("../../packages/transport/src/index.ts")>("/packages/transport/src/index.ts"),
    ]);
    const root = web.createServerScope();
    const abort = new AbortController();
    try {
      const sessionId = brand<SessionId>("slash-command-registration");
      await root.get(sessions.SessionManager).create({ id: sessionId, workspaceId: "fixture" });
      const session = root.get(sessions.SessionManager).sessions.get(sessionId)?.scope!;
      const registry = session.get(slash.SlashCommandRegistry);
      const stream = serverCalls(root.get(transport.ServerTransport), ownerMeta)
        .handleStream("/stream/state-sync:slash-commands.commands", [sessionId], undefined, abort.signal)
        [Symbol.asyncIterator]();
      const initial = await stream.next();
      expect(initial.value).toMatchObject({
        type: "snapshot",
        snapshot: { value: expect.any(Array) },
      });

      const extension = session.createChild();
      const command = Object.assign(new slash.BuiltinSlashCommand(), {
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
  } finally {
    vi.unstubAllEnvs();
    await modules.close();
  }
});

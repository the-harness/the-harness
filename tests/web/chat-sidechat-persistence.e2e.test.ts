import { expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { serverCalls } from "../helpers/server-calls.ts";

it("keeps a sidechat out of the catalog when registration fails after the fork", async () => {
  const modules = await createHarnessModules();
  vi.stubEnv("HARNESS_CHAT_DB", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  try {
    const [web, catalog, chat, sqlite, transport] = await Promise.all([
      modules.load<typeof import("../../apps/web/src/server/scope.ts")>("/apps/web/src/server/scope.ts"),
      modules.load<typeof import("../../packages/session-catalog/src/index.ts")>(
        "/packages/session-catalog/src/index.ts",
      ),
      modules.load<typeof import("../../packages/chat-session/src/types.ts")>(
        "/packages/chat-session/src/types.ts",
      ),
      modules.load<typeof import("../../packages/sqlite/src/index.ts")>("/packages/sqlite/src/index.ts"),
      modules.load<typeof import("../../packages/transport/src/index.ts")>(
        "/packages/transport/src/index.ts",
      ),
    ]);
    const root = web.createServerScope({ mockLlm: true });
    const database = root.get(sqlite.SqliteService);
    try {
      const sessions = root.get(catalog.SessionCatalog);
      const source = sessions.create({
        workspaceId: "default",
        meta: { [chat.CHAT_REASONING_META_KEY]: { mock: true } },
      });
      const server = serverCalls(root.get(transport.ServerTransport));
      await server.handleCall("chat.loadMessages", [source.id], {});
      await database.flush();
      const failure = new Error("Sidechat catalog metadata could not be serialized");
      const reasoning = source.meta?.[chat.CHAT_REASONING_META_KEY] as Record<string, unknown>;
      Object.defineProperty(reasoning, "mock", {
        enumerable: true,
        get() {
          throw failure;
        },
      });
      await expect(server.handleCall("sidechat.create", [source.id], {}))
        .rejects.toThrow(failure.message);
      await expect(database.flush()).rejects.toThrow(failure.message);
      const laterId = crypto.randomUUID();
      expect(() => sessions.create({ id: laterId, workspaceId: "default" })).toThrow(failure.message);

      const branches = database.read<{ id: string }>("SELECT id FROM tree_branches WHERE id != ?", source.id);
      expect(branches).toHaveLength(1);
      expect(sessions.get(branches[0]!.id)).toBeUndefined();
      const persisted = database.read<{ id: string }>("SELECT id FROM session_catalog ORDER BY id");
      expect(persisted.map((entry) => entry.id)).toEqual([source.id]);
    } finally {
      await database.close().catch(() => {});
      root.dispose();
    }
  } finally {
    vi.unstubAllEnvs();
    await modules.close();
  }
});

it("forks before each user input within a committed or pending batch", async () => {
  const modules = await createHarnessModules();
  vi.stubEnv("HARNESS_CHAT_DB", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  try {
    const [web, catalog, chat, sessions, llm, transport, contextModule] = await Promise.all([
      modules.load<typeof import("../../apps/web/src/server/scope.ts")>("/apps/web/src/server/scope.ts"),
      modules.load<typeof import("../../packages/session-catalog/src/index.ts")>(
        "/packages/session-catalog/src/index.ts",
      ),
      modules.load<typeof import("../../packages/chat-session/src/index.ts")>(
        "/packages/chat-session/src/index.ts",
      ),
      modules.load<typeof import("../../packages/session-manager/src/index.ts")>(
        "/packages/session-manager/src/index.ts",
      ),
      modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      modules.load<typeof import("../../packages/transport/src/index.ts")>(
        "/packages/transport/src/index.ts",
      ),
      modules.load<typeof import("../../packages/context/src/index.ts")>("/packages/context/src/index.ts"),
    ]);
    const root = web.createServerScope({ mockLlm: true });
    try {
      const source = root.get(catalog.SessionCatalog).create({ workspaceId: "default" });
      const context = root.get(sessions.SessionManager).get(source.id)!.get(chat.ChatSession).context;
      const user = (id: string) => llm.UserMessage.create({
        id,
        content: [llm.TextBlock.create({ text: id })],
      });
      context.pending.push(user("first"), user("second"));
      context.batch();
      context.pending.push(user("third"), user("fourth"));

      const history = context.readBackward();
      const iterator = history[Symbol.asyncIterator]();
      const latest = await iterator.next();
      expect(latest.value?.index).toBe(0);
      expect(latest.value?.messages.filter((message) => message instanceof llm.UserMessage).map(({ id }) => id))
        .toEqual(["first", "second"]);
      await iterator.return?.();

      const server = serverCalls(root.get(transport.ServerTransport));
      const create = (beforeMessageId?: string) =>
        server.handleCall("sidechat.create", [source.id], { beforeMessageId }) as Promise<string>;
      const read = async (id: string) => {
        const child = root.get(sessions.SessionManager).get(id)!.get(chat.ChatSession);
        const { messages } = await child.loadMessages();
        return messages.map((message) => llm.Message.deserialize(message).id);
      };
      const fork = async (beforeMessageId?: string) => read(await create(beforeMessageId));
      expect(await fork("first")).toEqual([]);
      expect(await fork("second")).toEqual(["first"]);
      expect(await fork("fourth")).toEqual(["first", "second", "third"]);
      expect(await fork()).toEqual(["first", "second"]);

      const [left, right] = await Promise.all([create("second"), create("second")]);
      expect(left).not.toBe(right);
      expect(await Promise.all([read(left), read(right)])).toEqual([["first"], ["first"]]);

      const existing = root.get(catalog.SessionCatalog).items.length;
      const originalFork = contextModule.Context.prototype.fork;
      const moveBoundary = vi.spyOn(contextModule.Context.prototype, "fork").mockImplementationOnce(
        function (this: typeof context, options) {
          context.unbatch();
          context.pending.splice(0, context.pending.length, user("replacement"), user("new boundary"));
          context.batch();
          return originalFork.call(this, options);
        },
      );
      try {
        await expect(create("second")).rejects.toThrow("The message at the context cursor changed.");
        expect(root.get(catalog.SessionCatalog).items).toHaveLength(existing);
      } finally {
        moveBoundary.mockRestore();
      }
    } finally {
      root.dispose();
    }
  } finally {
    vi.unstubAllEnvs();
    await modules.close();
  }
});

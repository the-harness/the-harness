import { brand } from "@harness/brand";
import { expect, it, vi } from "vite-plus/test";
import type { MessageId } from "../../packages/llm/src/index.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { createOwnerMeta } from "../helpers/access.ts";

it("keeps a sidechat out of the catalog when registration fails after the fork", async () => {
  const modules = await createHarnessModules();
  const ownerMeta = await createOwnerMeta(modules.load);
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  try {
    const [web, managerMod, chat, sqlite, transport] = await Promise.all([
      modules.load<typeof import("../../apps/web/src/server/scope.ts")>("/apps/web/src/server/scope.ts"),
      modules.load<typeof import("../../packages/session-manager/src/index.ts")>(
        "/packages/session-manager/src/index.ts",
      ),
      modules.load<typeof import("../../packages/session-digest/src/types.ts")>(
        "/packages/session-digest/src/types.ts",
      ),
      modules.load<typeof import("../../packages/sqlite/src/index.ts")>("/packages/sqlite/src/index.ts"),
      modules.load<typeof import("../../packages/transport/src/index.ts")>(
        "/packages/transport/src/index.ts",
      ),
    ]);
    const root = web.createServerScope({ mockLlm: true });
    await root.ready();
    const database = root.get(sqlite.SqliteService);
    try {
      const manager = root.get(managerMod.SessionManager);
      const sourceId = await manager.create();
      const server = serverCalls(root.get(transport.ServerTransport), ownerMeta);
      await server.handleCall("modelSelection.configure", [sourceId], {
        modelId: "mock:mock-model",
        options: { reasoning: true },
      });
      await server.handleCall("chatTranscript.loadMessages", [sourceId], {});
      await database.flush();
      const failure = new Error("Sidechat catalog metadata could not be serialized");
      const digestStore = root.get(
        (await modules.load<typeof import("../../packages/session-digest/src/index.ts")>(
          "/packages/session-digest/src/index.ts",
        )).SessionDigestStore,
      );
      const { SessionModelOptionsField } = await modules.load<
        typeof import("../../packages/model-selection/src/index.ts")
      >("/packages/model-selection/src/index.ts");
      const reasoning = digestStore.digests
        .get(sourceId)
        ?.get(SessionModelOptionsField) as Record<string, unknown>;
      Object.defineProperty(reasoning, "mock", {
        enumerable: true,
        get() {
          throw failure;
        },
      });
      await expect(server.handleCall("sidechat.create", [sourceId], {}))
        .rejects.toThrow(failure.message);
      await expect(database.flush()).rejects.toThrow(failure.message);
      const laterId = crypto.randomUUID();
      await expect(manager.create({ id: laterId })).rejects.toThrow(failure.message);

      const branches = await database.read<{ id: string }>("SELECT id FROM tree_branches WHERE id != ?", sourceId);
      expect(branches).toHaveLength(1);
      expect(manager.sessions.get(branches[0]!.id)).toBeUndefined();
      const persisted = await database.read<{ id: string }>("SELECT id FROM session_catalog ORDER BY id");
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
  const ownerMeta = await createOwnerMeta(modules.load);
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  try {
    const [web, transcripts, sessions, llm, transport, contextModule] = await Promise.all([
      modules.load<typeof import("../../apps/web/src/server/scope.ts")>("/apps/web/src/server/scope.ts"),
      modules.load<typeof import("../../packages/chat-transcript/src/index.ts")>(
        "/packages/chat-transcript/src/index.ts",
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
    const root = web.createServerScope();
    await root.ready();
    try {
      const sourceId = await root.get(sessions.SessionManager).create();
      const sourceScope = root.get(sessions.SessionManager).sessions.get(sourceId)?.scope!;
      await sourceScope.ready();
      const context = sourceScope.get(contextModule.Context);
      await sourceScope.ready();
      const user = (id: string) => llm.UserMessage.create({
        id: brand<MessageId>(id),
        content: [llm.TextBlock.create({ text: id })],
      });
      context.pending.push(user("first"), user("second"));
      context.commit();
      context.pending.push(user("third"), user("fourth"));

      const entries = (await Array.fromAsync(context.readBackward())).reverse();
      expect(entries.map(({ index }) => index)).toEqual([0, 1]);
      expect(
        entries
          .map(({ message }) => message)
          .filter((message) => message instanceof llm.UserMessage)
          .map(({ id }) => id),
      ).toEqual(["first", "second"]);

      const server = serverCalls(root.get(transport.ServerTransport), ownerMeta);
      const create = (beforeMessageId?: string) =>
        server.handleCall("sidechat.create", [sourceId], { beforeMessageId }) as Promise<string>;
      const read = async (id: string) => {
        const child = root.get(sessions.SessionManager).sessions.get(id)?.scope!.get(transcripts.ChatTranscriptService);
        const { entries } = await child.loadMessages();
        return entries.map(({ message }) => llm.Message.deserialize(message).id);
      };
      const fork = async (beforeMessageId?: string) => read(await create(beforeMessageId));
      expect(await fork("first")).toEqual([]);
      expect(await fork("second")).toEqual(["first"]);
      expect(await fork("fourth")).toEqual(["first", "second", "third"]);
      expect(await fork()).toEqual(["first", "second"]);

      const [left, right] = await Promise.all([create("second"), create("second")]);
      expect(left).not.toBe(right);
      expect(await Promise.all([read(left), read(right)])).toEqual([["first"], ["first"]]);

      // No model is selected here, so the pending batch never starts a run: every fork walks a
      // quiescent timeline and the clone's backward walk cannot race a streamed chunk.
      const existing = root.get(sessions.SessionManager).sessions.size;
      const originalClone = contextModule.Context.prototype.clone;
      const moveBoundary = vi.spyOn(contextModule.Context.prototype, "clone").mockImplementationOnce(
        async function (this: typeof context, at, id, expectedNextId) {
          await context.reset(0);
          context.commit([user("replacement"), user("new boundary")]);
          return originalClone.call(this, at, id, expectedNextId);
        },
      );
      try {
        await expect(create("second")).rejects.toThrow("The message at the context cursor changed.");
        expect(root.get(sessions.SessionManager).sessions.size).toBe(existing);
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

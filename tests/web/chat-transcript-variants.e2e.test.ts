import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";
import { brand } from "@harness/brand";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { createOwnerMeta } from "../helpers/access.ts";

describe("chat.loadMessages", () => {
  it("restores user and assistant message variants from a reopened transcript", { timeout: 30_000 }, async () => {
    const modules = await createHarnessModules();
    const ownerMeta = await createOwnerMeta(modules.load);
    const dir = mkdtempSync(join(tmpdir(), "harness-chat-load-"));
    // The web scope opens this file under HARNESS_DATA_DIR; the seed scope must use the same one.
    const dbPath = join(dir, "harness.db");
    vi.stubEnv("HARNESS_DATA_DIR", dir);
    vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
    try {
      const [web, di, sqlite, tree, context, llm, transport] = await Promise.all([
        modules.load<typeof import("../../apps/web/src/server/scope.ts")>(
          "/apps/web/src/server/scope.ts",
        ),
        modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
        modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
          "/packages/sqlite/src/index.ts",
        ),
        modules.load<typeof import("../../packages/linked-tree/src/index.ts")>(
          "/packages/linked-tree/src/index.ts",
        ),
        modules.load<typeof import("../../packages/context/src/index.ts")>(
          "/packages/context/src/index.ts",
        ),
        modules.load<typeof import("../../packages/llm/src/index.ts")>(
          "/packages/llm/src/index.ts",
        ),
        modules.load<typeof import("../../packages/transport/src/index.ts")>(
        "/packages/transport/src/index.ts",
      ),
      ]);

      const sessionId = brand<SessionId>("test-session-1");
      const { HARNESS_SCHEMA_VERSION } = await modules.load<
        typeof import("../../apps/web/src/server/database.ts")
      >("/apps/web/src/server/database.ts");
      // Session scopes are mounted as `session:<id>`; the Context branch id follows the scope id.
      const seed = di.Scope.createRoot({ id: `session:${sessionId}` });
      seed.provideAll([
        di.createDescriptor(sqlite.SqliteService, { path: dbPath, schemaVersion: HARNESS_SCHEMA_VERSION }),
        tree.LinkedTree,
        context.Context,
      ]);
      await seed.ready();
      const sqliteWriter = seed.get(sqlite.SqliteService);
      try {
        const ctx = seed.get(context.Context);
        ctx.pending.push(
          llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hello" })] }),
          llm.AssistantMessage.create({
            provider: "mock",
            model: "mock-model",
            content: [llm.TextBlock.create({ text: "hi there" })],
          }),
        );
        ctx.commit();
      } finally {
        seed.dispose();
        await sqliteWriter.close();
      }

      const restored = web.createServerScope();
      await restored.ready();
      const sqliteReader = restored.get(sqlite.SqliteService);
      const { SessionManager } = await modules.load<
        typeof import("../../packages/session-manager/src/index.ts")
      >("/packages/session-manager/src/index.ts");
      try {
        await restored.get(SessionManager).create({ id: sessionId, workspaceId: "default" });
        const page = (await serverCalls(restored.get(transport.ServerTransport), ownerMeta)
          .handleCall("chatTranscript.loadMessages", [sessionId], {
            limit: 30,
          })) as import("../../packages/chat-transcript/src/types.ts").ChatMessagesPage;
        const messages = page.entries.map(({ message }) => llm.Message.deserialize(message));

        expect(messages).toHaveLength(2);
        expect(messages[0]).toBeInstanceOf(llm.UserMessage);
        expect(messages[1]).toBeInstanceOf(llm.AssistantMessage);
        expect(
          messages
            .filter((message) => message instanceof llm.ContentMessage)
            .map((message) => llm.extractText(message.content)),
        ).toEqual(["hello", "hi there"]);
        expect(page.hasMore).toBe(false);
      } finally {
        restored.dispose();
        await sqliteReader.close();
      }
    } finally {
      vi.unstubAllEnvs();
      await modules.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

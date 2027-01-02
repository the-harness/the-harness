import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { brand } from "@harness/brand";
import * as web from "../../apps/web/src/server/scope.ts";
import * as context from "../../packages/context/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as tree from "../../packages/linked-tree/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import { SessionManager } from "../../packages/session-manager/src/index.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
import * as transport from "../../packages/transport/src/index.ts";
import { ownerMeta } from "../helpers/access.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

describe("chat.loadMessages", () => {
  it("restores user and assistant message variants from a reopened transcript", { timeout: 30_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "harness-chat-load-"));
    // The web scope opens this file under HARNESS_DATA_DIR; the seed scope must use the same one.
    const dbPath = join(dir, "harness.db");
    stubServerEnv({ HARNESS_DATA_DIR: dir });
    try {
      const sessionId = brand<SessionId>("test-session-1");
      // Session scopes are mounted as `session:<id>`; the Context branch id follows the scope id.
      const seed = di.Scope.createRoot({ id: `session:${sessionId}` });
      seed.provideAll([
        di.createDescriptor(sqlite.SqliteService, { path: dbPath }),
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
      try {
        await restored.get(SessionManager).create({ id: sessionId, workspaceId: "default" });
        const page = (await serverCalls(restored.get(transport.ServerTransport), ownerMeta())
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
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

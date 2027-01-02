import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { brand } from "@harness/brand";
import { ChatTranscriptService } from "../../packages/chat-transcript/src/index.ts";
import { Context } from "../../packages/context/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import { LinkedTree } from "../../packages/linked-tree/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import { SessionManager } from "../../packages/session-manager/src/index.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { SqliteService } from "../../packages/sqlite/src/index.ts";

it("pages pending messages across hidden batches and restores the same visible history from SQLite", { timeout: 30_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "transcript-pagination-"));
  try {
    const message = (text: string) => llm.AssistantMessage.create({ provider: "fixture", model: "fixture", content: [llm.TextBlock.create({ text })] });
    const open = async () => {
      const root = di.Scope.createRoot({ id: "pagination" });
      root.provideAll([di.createDescriptor(SqliteService, { path: join(dir, "chat.db") }), LinkedTree, Context, SessionManager, ChatTranscriptService]);
      await root.ready();
      const sessions = root.get(SessionManager);
      const sessionId = brand<SessionId>("pagination");
      if (!sessions.sessions.has(sessionId)) await sessions.create({ id: sessionId });
      const scope = root;
      await scope.ready();
      return { root, scope, database: root.get(SqliteService) };
    };
    const verify = async (service: InstanceType<typeof ChatTranscriptService>, expected: string[]) => {
      const seen: string[] = [];
      let before: number | undefined;
      for (let pageNumber = 0; pageNumber < 10; pageNumber++) {
        const page = await service.loadMessages({ limit: 1, before });
        expect(page.entries.length).toBeGreaterThan(0);
        seen.unshift(...page.entries.map(({ message }) => llm.extractText((llm.Message.deserialize(message) as InstanceType<typeof llm.AssistantMessage>).content)));
        if (!page.hasMore) break;
        expect(page.nextBefore).not.toBeNull();
        if (before !== undefined) expect(page.nextBefore!).toBeLessThan(before);
        before = page.nextBefore!;
      }
      expect(seen).toEqual(expected);
    };
    let opened = await open();
    try {
      const context = opened.scope.get(Context);
      const hiddenStart = llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hidden beginning" })], triggersStep: false });
      context.pending.push(hiddenStart); context.commit();
      context.pending.push(message("oldest")); context.commit();
      for (let index = 0; index < 3; index++) {
        const hidden = llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hidden" })], triggersStep: false });
        context.pending.push(hidden); context.commit();
      }
      context.pending.push(message("latest stored")); context.commit();
      context.pending.push(message("pending"));
      // History is committed messages only; the queued input is not part of the transcript yet.
      await verify(opened.scope.get(ChatTranscriptService), ["oldest", "latest stored"]);
      context.commit();
    } finally { opened.root.dispose(); await opened.database.close(); }
    opened = await open();
    try { await verify(opened.scope.get(ChatTranscriptService), ["oldest", "latest stored", "pending"]); }
    finally { opened.root.dispose(); await opened.database.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("sets hasMore to false on the initial snapshot when only hidden messages precede startIndex", { timeout: 30_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "transcript-hidden-prefix-"));
  try {
    const root = di.Scope.createRoot({ id: "hidden-prefix" });
    root.provideAll([di.createDescriptor(SqliteService, { path: join(dir, "chat.db") }), LinkedTree, Context, SessionManager, ChatTranscriptService]);
    await root.ready();
    const database = root.get(SqliteService);
    try {
      const context = root.get(Context);
      for (let i = 0; i < 10; i++) {
        context.pending.push(llm.UserMessage.create({ content: [llm.TextBlock.create({ text: `hidden ${i}` })], triggersStep: false }));
      }
      for (let i = 0; i < 50; i++) {
        context.pending.push(llm.AssistantMessage.create({ provider: "fixture", model: "fixture", content: [llm.TextBlock.create({ text: `visible ${i}` })] }));
      }
      context.commit();
      const service = root.get(ChatTranscriptService);
      const controller = new AbortController();
      const iter = service.subscribe(controller.signal);
      const first = await iter.next();
      controller.abort();
      expect(first.done).toBe(false);
      expect(first.value?.startIndex).toBe(10);
      expect(first.value?.messages).toHaveLength(50);
      expect(first.value?.hasMore).toBe(false);
    } finally {
      root.dispose();
      await database.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

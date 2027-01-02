import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brand } from "@harness/brand";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import type { Message } from "@harness/llm";
import * as di from "../../packages/di/src/index.ts";
import * as treeMod from "../../packages/linked-tree/src/index.ts";
import * as llmMod from "@harness/llm";
import * as digestMod from "../../packages/session-digest/src/index.ts";
import * as chatTypesMod from "../../packages/chat-transcript/src/types.ts";
import * as digestTypesMod from "../../packages/session-digest/src/types.ts";
import * as managerMod from "../../packages/session-manager/src/index.ts";
import { SessionSearchService } from "../../packages/session-search/src/index.ts";
import * as searchSetups from "../../packages/session-search/src/setups.ts";
import * as sqliteMod from "../../packages/sqlite/src/index.ts";
import * as workspaceMod from "../../packages/workspace-catalog/src/index.ts";

let tempDir: string;

beforeAll(() => {
  tempDir = mkdtempSync(join(tmpdir(), "harness-session-search-cjk-"));
});

afterAll(() => {
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

async function createEnv(dbName: string) {
  const scope = di.Scope.createRoot();
  scope.provideAll([
    di.createDescriptor(sqliteMod.SqliteService, { path: join(tempDir, dbName) }),
    treeMod.LinkedTree,
    workspaceMod.WorkspaceCatalog,
    digestMod.SessionDigestStore,
    managerMod.SessionManager,
    SessionSearchService,
  ]);
  scope.setup(() => {
    searchSetups.useSessionSearchRemoveHook();
    searchSetups.useSessionSearchIndexHook();
    searchSetups.useSessionSearchSyncOnStart();
  });
  await scope.ready();

  const sqlite = scope.get(sqliteMod.SqliteService);
  const tree = scope.get(treeMod.LinkedTree<{ message: Record<string, unknown> }>);
  const digestStore = scope.get(digestMod.SessionDigestStore);
  const manager = scope.get(managerMod.SessionManager);
  const search = scope.get(SessionSearchService);

  const createSession = async (workspaceId: string) => {
    const id = crypto.randomUUID();
    const digest = digestStore.get(id);
    digest.set(digestTypesMod.sessionWorkspaceIdField, brand<WorkspaceId>(workspaceId));
    digest.set(digestTypesMod.sessionCreatedAtField, Date.now());
    await manager.create({ id, draft: false });
    return { id };
  };

  const appendUserMessage = async (sessionId: string, text: string, timestamp: number) => {
    const branchId = `session:${sessionId}`;
    const branch = (await tree.open(branchId)) ?? (await tree.create(branchId, null, undefined));
    branch.append(
      [
        {
          message: {
            $variants: ["core:llm:user"],
            id: crypto.randomUUID(),
            triggersStep: true,
            content: [{ $variants: ["core:llm:text"], text }],
            meta: { [chatTypesMod.ChatTimestampField.name]: timestamp },
          },
        },
      ],
      undefined,
    );
  };

  return {
    scope,
    sqlite,
    manager,
    search,
    createSession,
    appendUserMessage,
    async close() {
      await sqlite.close();
      scope.dispose();
    },
  };
}

function makeUser(text: string, timestamp: number): Message {
  const meta = new llmMod.MessageMeta();
  meta.set(chatTypesMod.ChatTimestampField, timestamp);
  return new llmMod.UserMessage({
    content: [new llmMod.TextBlock({ text })],
    meta,
  });
}

describe("SessionSearchService contentless FTS5 and CJK bigram index", () => {
  it("indexes CJK bigrams and contentless trigrams, supports 1-2 char CJK queries, and cleans up on removal", async () => {
    const env = await createEnv("cjk-fts.db");
    try {
      const s1 = await env.createSession("ws-cjk");
      await env.appendUserMessage(s1.id, "\u4f18\u5316\u4f1a\u8bdd\u641c\u7d22\u7684\u4e2d\u6587\u53cc\u5b57\u5012\u6392\u7d22\u5f15\u548c alpha_trigram_token", 1000);
      await env.sqlite.flush();
      await env.search.syncSession(s1.id);
      await env.sqlite.flush();

      const docs = await env.sqlite.read<{ id: number; text_preview: string }>(
        "SELECT id, text_preview FROM session_search_docs",
      );
      expect(docs).toHaveLength(1);
      const cjkRows = await env.sqlite.read<{ rowid: number }>(
        'SELECT rowid FROM "session_search_cjk_user" WHERE "session_search_cjk_user" MATCH ?',
        '"\u53cc\u5b57"',
      );
      expect(cjkRows).toHaveLength(1);

      // 2-char CJK query via cjk_fts
      const twoChar = await env.search.searchSessionsPage({ query: "\u53cc\u5b57" });
      expect(twoChar.items).toHaveLength(1);
      expect(twoChar.items[0]!.sessionId).toBe(s1.id);

      // 1-char CJK query (prefix & trailing character) via cjk_fts
      const oneCharPrefix = await env.search.searchSessionsPage({ query: "\u641c" });
      expect(oneCharPrefix.items).toHaveLength(1);
      const oneCharTail = await env.search.searchSessionsPage({ query: "\u5f15" });
      expect(oneCharTail.items).toHaveLength(1);

      // 3+ char query via contentless trigram FTS5
      const trigram = await env.search.searchSessionsPage({ query: "alpha_trigram_token" });
      expect(trigram.items).toHaveLength(1);

      // Negation with CJK
      const negated = await env.search.searchSessionsPage({ query: "\u53cc\u5b57 -\u5012\u6392" });
      expect(negated.items).toHaveLength(0);

      // Verify contentless FTS5 tables are populated and cleaned up on removeSession
      const ftsBefore = await env.sqlite.read<{ rowid: number }>(
        'SELECT rowid FROM "session_search_cjk_user" WHERE "session_search_cjk_user" MATCH ?',
        '"\u53cc\u5b57"',
      );
      expect(ftsBefore).toHaveLength(1);

      env.search.removeSession(s1.id);
      await new Promise((resolve) => setTimeout(resolve, 30));
      await env.sqlite.flush();

      const ftsAfter = await env.sqlite.read<{ rowid: number }>(
        'SELECT rowid FROM "session_search_cjk_user" WHERE "session_search_cjk_user" MATCH ?',
        '"\u53cc\u5b57"',
      );
      expect(ftsAfter).toHaveLength(0);
    } finally {
      await env.close();
    }
  });

  it("compresses long text_preview with Zstd, raises truncation limits, and searches 2-char non-CJK queries across compressed rows", async () => {
    const env = await createEnv("zstd-docs.db");
    try {
      const s2 = await env.createSession("ws-zstd");
      const longBody = `${"padding word ".repeat(1_800)} zx tail_zstd_needle`;
      await env.appendUserMessage(s2.id, longBody, 2000);
      await env.sqlite.flush();
      await env.search.syncSession(s2.id);
      await env.sqlite.flush();

      const stored = await env.sqlite.read<{ text_preview: string | Uint8Array }>(
        "SELECT text_preview FROM session_search_docs WHERE session_id = ?",
        s2.id,
      );
      expect(stored).toHaveLength(1);
      expect(stored[0]!.text_preview).toBeInstanceOf(Uint8Array);

      const tailHit = await env.search.searchSessionsPage({ query: "tail_zstd_needle" });
      expect(tailHit.items).toHaveLength(1);
      expect(tailHit.items[0]!.sessionId).toBe(s2.id);

      const shortHit = await env.search.searchSessionsPage({ query: "zx" });
      expect(shortHit.items).toHaveLength(1);
      expect(shortHit.items[0]!.sessionId).toBe(s2.id);

      const msgs = await env.search.getSessionMessages({ sessionId: s2.id });
      expect(msgs.messages).toHaveLength(1);
      expect(msgs.messages[0]!.snippet.startsWith("padding word")).toBe(true);
    } finally {
      await env.close();
    }
  });

  it("syncAll indexes newest sessions first, yields across slices, and supports abort/resume", async () => {
    const env = await createEnv("sliced-sync.db");
    try {
      const oldSession = await env.createSession("ws-slice");
      const newSession = await env.createSession("ws-slice");
      await env.appendUserMessage(oldSession.id, "older_session_marker", 1000);
      await new Promise((resolve) => setTimeout(resolve, 10));
      await env.appendUserMessage(newSession.id, "newer_session_marker", 2000);
      await env.sqlite.flush();

      const syncOrder: string[] = [];
      const origSyncSession = (env.search as any).doSyncSession.bind(env.search);
      (env.search as any).doSyncSession = async (id: string, signal?: AbortSignal) => {
        syncOrder.push(id);
        return origSyncSession(id, signal);
      };

      const ac = new AbortController();
      await env.search.syncAll({ signal: ac.signal });
      await env.sqlite.flush();

      expect(syncOrder).toEqual([newSession.id, oldSession.id]);

      const newerHit = await env.search.searchSessionsPage({ query: "newer_session_marker" });
      const olderHit = await env.search.searchSessionsPage({ query: "older_session_marker" });
      expect(newerHit.items).toHaveLength(1);
      expect(olderHit.items).toHaveLength(1);

      const aborted = new AbortController();
      aborted.abort();
      await expect(env.search.syncAll({ signal: aborted.signal })).rejects.toThrow();
    } finally {
      await env.close();
    }
  });
});

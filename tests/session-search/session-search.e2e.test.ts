import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brand } from "@harness/brand";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import type { Message, ToolCallId } from "../../packages/llm/src/index.ts";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type DiModule = typeof import("../../packages/di/src/index.ts");
type FsModule = typeof import("../../packages/fs/src/index.ts");
type SqliteModule = typeof import("../../packages/sqlite/src/index.ts");
type LinkedTreeModule = typeof import("../../packages/linked-tree/src/index.ts");
type ContextModule = typeof import("../../packages/context/src/index.ts");
type SessionManagerModule = typeof import("../../packages/session-manager/src/index.ts");
type SessionDigestModule = typeof import("../../packages/session-digest/src/index.ts");
type SessionDigestTypesModule = typeof import("../../packages/session-digest/src/types.ts");
type SessionTitleTypesModule = typeof import("../../packages/session-title/src/types.ts");
type WorkspaceCatalogModule = typeof import("../../packages/workspace-catalog/src/index.ts");
type LlmModule = typeof import("../../packages/llm/src/index.ts");
type AgentLoopModule = typeof import("../../packages/agent-loop/src/index.ts");
type VariantsModule = typeof import("../../packages/variants/src/index.ts");
type ChatTypesModule = typeof import("../../packages/session-digest/src/types.ts");
type SearchModule = typeof import("../../packages/session-search/src/index.ts");

let harness: HarnessModules;
let di: DiModule;
let fsMod: FsModule;
let sqliteMod: SqliteModule;
let treeMod: LinkedTreeModule;
let contextMod: ContextModule;
let managerMod: SessionManagerModule;
let digestMod: SessionDigestModule;
let digestTypesMod: SessionDigestTypesModule;
let titleTypesMod: SessionTitleTypesModule;
let workspaceMod: WorkspaceCatalogModule;
let llmMod: LlmModule;
let agentLoopMod: AgentLoopModule;
let variantsMod: VariantsModule;
let chatTypesMod: ChatTypesModule;
let searchMod: SearchModule;
let tempDir: string;

beforeAll(async () => {
  harness = await createHarnessModules();
  [
    di,
    fsMod,
    sqliteMod,
    treeMod,
    contextMod,
    managerMod,
    digestMod,
    digestTypesMod,
    titleTypesMod,
    workspaceMod,
    llmMod,
    agentLoopMod,
    variantsMod,
    chatTypesMod,
    searchMod,
  ] = await Promise.all([
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<FsModule>("/packages/fs/src/index.ts"),
    harness.load<SqliteModule>("/packages/sqlite/src/index.ts"),
    harness.load<LinkedTreeModule>("/packages/linked-tree/src/index.ts"),
    harness.load<ContextModule>("/packages/context/src/index.ts"),
    harness.load<SessionManagerModule>("/packages/session-manager/src/index.ts"),
    harness.load<SessionDigestModule>("/packages/session-digest/src/index.ts"),
    harness.load<SessionDigestTypesModule>("/packages/session-digest/src/types.ts"),
    harness.load<SessionTitleTypesModule>("/packages/session-title/src/types.ts"),
    harness.load<WorkspaceCatalogModule>("/packages/workspace-catalog/src/index.ts"),
    harness.load<LlmModule>("/packages/llm/src/index.ts"),
    harness.load<AgentLoopModule>("/packages/agent-loop/src/index.ts"),
    harness.load<VariantsModule>("/packages/variants/src/index.ts"),
    harness.load<ChatTypesModule>("/packages/session-digest/src/types.ts"),
    harness.load<SearchModule>("/packages/session-search/src/setups.ts"),
  ]);
  tempDir = mkdtempSync(join(tmpdir(), "harness-session-search-"));
});

afterAll(async () => {
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  await harness?.close();
});

async function createEnv(dbName: string) {
  const scope = di.Scope.createRoot();
  scope.provideAll([
    di.createDescriptor(sqliteMod.SqliteService, { path: join(tempDir, dbName) }),
    treeMod.LinkedTree,
    workspaceMod.WorkspaceCatalog,
    digestMod.SessionDigestStore,
    managerMod.SessionManager,
    searchMod.SessionSearchService,
  ]);
  scope.setup(() => {
    searchMod.useSessionSearchRemoveHook();
    searchMod.useSessionSearchIndexHook();
    searchMod.useSessionSearchSyncOnStart();
  });
  await scope.ready();

  const sqlite = scope.get(sqliteMod.SqliteService);
  const digestStore = scope.get(digestMod.SessionDigestStore);
  const manager = scope.get(managerMod.SessionManager);
  const workspaces = scope.get(workspaceMod.WorkspaceCatalog);
  const search = scope.get(searchMod.SessionSearchService);

  const createSession = async (workspaceId: string, parentId?: string) => {
    const id = crypto.randomUUID();
    const digest = digestStore.get(id);
    digest.set(digestTypesMod.sessionWorkspaceIdField, brand<WorkspaceId>(workspaceId));
    digest.set(digestTypesMod.sessionCreatedAtField, Date.now());
    await manager.create({ id, parentId });
    return { id };
  };

  const rename = (sessionId: string, title: string) => {
    digestStore.get(sessionId).set(titleTypesMod.sessionTitleField, title);
  };

  const attachContext = (sessionId: string) => {
    const sessionScope = manager.sessions.get(sessionId)?.scope!;
    sessionScope.provide(contextMod.Context);
    return sessionScope.get(contextMod.Context);
  };

  return {
    scope,
    sqlite,
    manager,
    digestStore,
    createSession,
    rename,
    workspaces,
    search,
    attachContext,
    async close() {
      await sqlite.close();
      scope.dispose();
    },
  };
}

function makeUser(text: string, timestamp?: number): Message {
  const meta = new llmMod.MessageMeta();
  if (timestamp !== undefined) meta.set(chatTypesMod.ChatTimestampField, timestamp);
  return new llmMod.UserMessage({
    content: [new llmMod.TextBlock({ text })],
    meta,
  });
}

function makeAssistant(
  opts: { text?: string; thinking?: string; toolCall?: { name: string; args: string } },
  timestamp?: number,
): Message {
  const blocks = [];
  if (opts.thinking) blocks.push(new llmMod.ThinkingBlock({ thinking: opts.thinking }));
  if (opts.text) blocks.push(new llmMod.TextBlock({ text: opts.text }));
  if (opts.toolCall) {
    blocks.push(
      new llmMod.ToolCallBlock({
        id: brand<ToolCallId>(crypto.randomUUID()),
        name: opts.toolCall.name,
        arguments: opts.toolCall.args,
      }),
    );
  }
  const meta = new llmMod.MessageMeta();
  if (timestamp !== undefined) meta.set(chatTypesMod.ChatTimestampField, timestamp);
  return new llmMod.AssistantMessage({
    provider: "test",
    model: "test-model",
    content: blocks,
    meta,
  });
}

function makeToolResult(toolName: string, text: string, timestamp?: number): Message {
  const meta = new llmMod.MessageMeta();
  if (timestamp !== undefined) meta.set(chatTypesMod.ChatTimestampField, timestamp);
  return new llmMod.ToolResultMessage({
    toolCallId: brand<ToolCallId>(crypto.randomUUID()),
    toolName,
    content: [new llmMod.TextBlock({ text })],
    meta,
  });
}

describe("SessionSearchService", () => {
  it("isolates FTS5 tables by type, excludes reasoning by default, and skips system control messages", async () => {
    const env = await createEnv("isolated-layers.db");
    await env.search.updateConfig({
      tool_result: { maxChars: 20 },
    });
    try {
      const s1 = await env.createSession("ws-1");
      env.rename(s1.id, "Alpha Migration");
      const ctx = env.attachContext(s1.id);
      await env.scope.ready();

      const supp = new llmMod.UserMessage({
        content: [new llmMod.TextBlock({ text: "secret_supplementary_marker" })],
        triggersStep: false,
      });
      const sys = new llmMod.SystemMessage({ content: [new llmMod.TextBlock({ text: "system_prompt_secret" })] });

      ctx.pending.push(
        supp,
        sys,
        makeUser("Deploy kubernetes cluster with helm", 1000),
        makeAssistant(
          {
            thinking: "internal_reasoning_chain_clue",
            text: "Use helm upgrade --install",
            toolCall: { name: "run_shell", args: '{"cmd":"helm status"}' },
          },
          2000,
        ),
        makeToolResult("run_shell", "TRUNCATED_HEAD_OK_TAIL_OMITTED_MARKER", 3000),
      );
      ctx.commit();
      await env.sqlite.flush();
      await env.search.syncSession(s1.id);
      await env.sqlite.flush();

      const suppPage = await env.search.searchSessionsPage({ query: "secret_supplementary_marker" });
      expect(suppPage.items).toHaveLength(0);
      const sysPage = await env.search.searchSessionsPage({ query: "system_prompt_secret" });
      expect(sysPage.items).toHaveLength(0);

      const defaultReasoning = await env.search.searchSessionsPage({
        query: "internal_reasoning_chain_clue",
      });
      expect(defaultReasoning.items).toHaveLength(0);

      const withReasoning = await env.search.searchSessionsPage({
        query: "internal_reasoning_chain_clue",
        excludeLayers: [],
      });
      expect(withReasoning.items).toHaveLength(1);
      expect(withReasoning.items[0]!.layer).toBe("reasoning");

      const omitted = await env.search.searchSessionsPage({ query: "OMITTED_MARKER" });
      expect(omitted.items).toHaveLength(0);
      const kept = await env.search.searchSessionsPage({ query: "TRUNCATED_HEAD" });
      expect(kept.items).toHaveLength(1);
      expect(kept.items[0]!.layer).toBe("tool_result");
    } finally {
      await env.close();
    }
  });

  it("supports layer-relay SearchHandle pagination without duplicates and lazy cold-layer skipping", async () => {
    const env = await createEnv("pagination.db");
    try {
      const sessions: string[] = [];
      const s0 = await env.createSession("ws-1");
      env.rename(s0.id, "Phoenix Deployment");
      sessions.push(s0.id);
      const c0 = env.attachContext(s0.id);

      const s1 = await env.createSession("ws-1");
      env.rename(s1.id, "Backend Task");
      sessions.push(s1.id);
      const c1 = env.attachContext(s1.id);

      const s2 = await env.createSession("ws-1");
      env.rename(s2.id, "Frontend Task");
      sessions.push(s2.id);
      const c2 = env.attachContext(s2.id);

      await env.scope.ready();

      c0.pending.push(makeUser("phoenix in user too", 1000));
      c0.commit();

      c1.pending.push(makeUser("investigate phoenix timeout", 2000));
      c1.commit();

      c2.pending.push(makeAssistant({ text: "phoenix assistant response" }, 3000));
      c2.commit();

      await env.sqlite.flush();
      await env.search.syncAll();
      await env.sqlite.flush();

      const page1 = await env.search.searchSessionsPage({ query: "phoenix", limit: 2 });
      expect(page1.items.map((i) => `${i.sessionId}:${i.layer}`)).toEqual([
        `${s0.id}:title`,
        `${s1.id}:user`,
      ]);
      expect(page1.hasMore).toBe(true);
      expect(page1.nextCursor).not.toBeNull();

      const page2 = await env.search.searchSessionsPage({
        query: "phoenix",
        limit: 2,
        cursor: page1.nextCursor!,
      });
      expect(page2.items.map((i) => `${i.sessionId}:${i.layer}`)).toEqual([
        `${s2.id}:assistant`,
      ]);

      const controller = new AbortController();
      const streamed: string[] = [];
      let aborted = false;
      try {
        for await (const ev of env.search.searchSessions({
          query: "phoenix",
          limit: 10,
          signal: controller.signal,
        })) {
          if (ev.type === "layer") {
            streamed.push(ev.layer);
            controller.abort();
          }
        }
      } catch (error) {
        aborted = error instanceof Error && error.name === "AbortError";
      }
      expect(aborted).toBe(true);
      expect(streamed).toEqual(["title"]);
    } finally {
      await env.close();
    }
  });

  it("handles LinkedTree COW fork with zero duplicate FTS writes and rewind rebuilds", async () => {
    const env = await createEnv("cow-fork-rewind.db");
    try {
      const parent = await env.createSession("ws-1");
      env.rename(parent.id, "Parent Session");
      const parentCtx = env.attachContext(parent.id);
      await env.scope.ready();

      parentCtx.pending.push(makeUser("shared_ancestor_keyword", 1000));
      parentCtx.commit();
      parentCtx.pending.push(makeUser("parent_only_before_rewind", 2000));
      parentCtx.commit();

      await env.sqlite.flush();
      await env.search.syncSession(parent.id);
      await env.sqlite.flush();

      // Fork before rewind (without parentId so removing parent does not cascade-delete the fork).
      const forkedId = crypto.randomUUID();
      const forkedDigest = env.digestStore.get(forkedId);
      forkedDigest.set(digestTypesMod.sessionWorkspaceIdField, brand<WorkspaceId>("ws-1"));
      forkedDigest.set(digestTypesMod.sessionCreatedAtField, Date.now());
      await parentCtx.clone(undefined, `session:${forkedId}`);
      await env.manager.create({ id: forkedId });
      await env.search.syncSession(forkedId);
      await env.sqlite.flush();

      // Verify zero duplicate FTS rows for shared nodes.
      const docCountRows = await env.sqlite.read<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM session_search_docs",
      );
      expect(docCountRows[0]!.cnt).toBe(2);

      // Rewind parent's second message and replace with a new message.
      await parentCtx.reset(1);
      parentCtx.pending.push(makeUser("parent_after_rewind_keyword", 3000));
      parentCtx.commit();
      await env.sqlite.flush();
      await env.search.syncSession(parent.id);
      await env.sqlite.flush();

      // Rewound message is no longer matched in parent, but still exists in forked child!
      const parentOnly = await env.search.searchSessionsPage({
        query: "parent_only_before_rewind",
        scope: { sessionIds: [parent.id] },
      });
      expect(parentOnly.items).toHaveLength(0);

      const inFork = await env.search.searchSessionsPage({
        query: "parent_only_before_rewind",
        scope: { sessionIds: [forkedId] },
      });
      expect(inFork.items).toHaveLength(1);

      const afterRewind = await env.search.searchSessionsPage({
        query: "parent_after_rewind_keyword",
        scope: { sessionIds: [parent.id] },
      });
      expect(afterRewind.items).toHaveLength(1);

      // Deleting parent still allows finding shared_ancestor_keyword via forked child.
      env.manager.remove(parent.id);
      await env.search.syncAll();
      await env.sqlite.flush();
      const viaFork = await env.search.searchSessionsPage({
        query: "shared_ancestor_keyword",
      });
      expect(viaFork.items).toHaveLength(1);
      expect(viaFork.items[0]!.sessionId).toBe(forkedId);
    } finally {
      await env.close();
    }
  });

  it("supports 1-2 char short queries, live in-memory overlay, scope filters, and searchSessionHits pagination", async () => {
    const env = await createEnv("short-live-hits.db");
    try {
      const ws1 = {
        id: "ws-app" as WorkspaceId,
        name: "App",
        executors: [{ folders: [fsMod.OsFsPath.create({ harnessId: "local" as never, path: "/repo/app" })] }],
      };
      const ws2 = {
        id: "ws-docs" as WorkspaceId,
        name: "Docs",
        executors: [{ folders: [fsMod.OsFsPath.create({ harnessId: "local" as never, path: "/repo/docs" })] }],
      };
      env.workspaces.host.items.push(ws1, ws2);

      const main = await env.createSession(ws1.id);
      env.rename(main.id, "DB Investigation");
      const sub = await env.createSession(ws1.id, main.id);
      env.rename(sub.id, "Subagent Run");
      const other = await env.createSession(ws2.id);
      env.rename(other.id, "Docs Review");

      const mainCtx = env.attachContext(main.id);
      const subCtx = env.attachContext(sub.id);
      await env.scope.ready();

      mainCtx.pending.push(makeUser("check db connection pool", 1000));
      mainCtx.commit();
      mainCtx.pending.push(makeUser("another db timeout log", 2000));
      mainCtx.commit();
      mainCtx.pending.push(makeAssistant({ text: "db retry succeeded" }, 3000));
      mainCtx.commit();

      // Live unbatched message in subCtx (not yet persisted to tree_nodes).
      subCtx.pending.push(makeUser("live_unbatched_db_probe qa", 4000));

      await env.sqlite.flush();
      await env.search.syncSession(main.id);
      await env.sqlite.flush();

      const shortGlobal = await env.search.searchSessionsPage({ query: "db" });
      expect(shortGlobal.items.length).toBeGreaterThanOrEqual(2);

      const liveHit = await env.search.searchSessionsPage({ query: "live_unbatched_db_probe" });
      expect(liveHit.items).toHaveLength(1);
      expect(liveHit.items[0]!.sessionId).toBe(sub.id);
      expect(liveHit.items[0]!.topHits[0]!.source).toBe("live");

      const noSubs = await env.search.searchSessionsPage({
        query: "db",
        scope: { includeSubSessions: false },
      });
      expect(noSubs.items.every((i) => i.sessionId !== sub.id)).toBe(true);

      const cwdFiltered = await env.search.searchSessionsPage({
        query: "Docs",
        scope: { cwd: "/repo/app/src" },
      });
      expect(cwdFiltered.items).toHaveLength(0);

      const shortSmall = await env.search.searchSessionsPage({
        query: "qa",
        scope: { sessionIds: [sub.id] },
      });
      expect(shortSmall.items).toHaveLength(1);

      const hitsPage1 = await env.search.searchSessionHits({
        sessionId: main.id,
        query: "db",
        limit: 2,
      });
      expect(hitsPage1.hits).toHaveLength(2);
      expect(hitsPage1.hasMore).toBe(true);
      expect(hitsPage1.nextCursor).not.toBeNull();
      for (const hit of hitsPage1.hits) {
        const r = hit.matchRanges[0]!;
        expect(hit.snippet.slice(r.start, r.end).toLowerCase()).toBe("db");
      }

      const hitsPage2 = await env.search.searchSessionHits({
        sessionId: main.id,
        query: "db",
        limit: 2,
        cursor: hitsPage1.nextCursor!,
      });
      expect(hitsPage2.hits).toHaveLength(1);
      expect(hitsPage2.hasMore).toBe(false);
    } finally {
      await env.close();
    }
  });

  it("persists config & index across restarts and rebuildIndex applies updated layer settings", async () => {
    const dbName = "restart-rebuild.db";
    let sessionId: string;

    const env1 = await createEnv(dbName);
    try {
      const s = await env1.createSession("ws-1");
      sessionId = s.id;
      env1.rename(s.id, "Restart Test");
      const ctx = env1.attachContext(s.id);
      await env1.scope.ready();

      ctx.pending.push(
        makeToolResult("shell", "HEAD_PART_0123456789_TAIL_REBUILD_TOKEN", 1000),
      );
      ctx.commit();
      await env1.sqlite.flush();

      await env1.search.updateConfig({ tool_result: { maxChars: 12 } });
      await env1.search.rebuildIndex();
      await env1.sqlite.flush();

      const beforeRebuild = await env1.search.searchSessionsPage({
        query: "TAIL_REBUILD_TOKEN",
      });
      expect(beforeRebuild.items).toHaveLength(0);
    } finally {
      await env1.close();
    }

    const env2 = await createEnv(dbName);
    try {
      expect(env2.search.getConfig().tool_result.maxChars).toBe(12);
      await env2.search.updateConfig({ tool_result: { maxChars: 500 } });
      await env2.search.rebuildIndex();
      await env2.sqlite.flush();

      const afterRebuild = await env2.search.searchSessionsPage({
        query: "TAIL_REBUILD_TOKEN",
      });
      expect(afterRebuild.items).toHaveLength(1);
      expect(afterRebuild.items[0]!.sessionId).toBe(sessionId!);

      await env2.search.updateConfig({ tool_result: { enabled: false } });
      await env2.search.rebuildIndex();
      await env2.sqlite.flush();

      const disabled = await env2.search.searchSessionsPage({
        query: "TAIL_REBUILD_TOKEN",
      });
      expect(disabled.items).toHaveLength(0);
    } finally {
      await env2.close();
    }
  });

  it("supports Obelisk-parity overview, boolean/fallback search, context expansion, raw payloads, fileHistory, and failures", async () => {
    const env = await createEnv("obelisk-parity.db");
    try {
      const ws1 = {
        id: "ws-1" as WorkspaceId,
        name: "App",
        executors: [{ folders: [fsMod.OsFsPath.create({ harnessId: "local" as never, path: "/repo/app" })] }],
      };
      const ws2 = {
        id: "ws-2" as WorkspaceId,
        name: "Docs",
        executors: [{ folders: [fsMod.OsFsPath.create({ harnessId: "local" as never, path: "/repo/docs" })] }],
      };
      env.workspaces.host.items.push(ws1, ws2);

      const s1 = await env.createSession("ws-1");
      env.rename(s1.id, "Auth Refactor");
      const s2 = await env.createSession("ws-2");
      env.rename(s2.id, "Current Invoking Session");

      const ctx1 = env.attachContext(s1.id);
      const ctx2 = env.attachContext(s2.id);
      await env.scope.ready();

      const longRawPayload = `START_${"X".repeat(120)}_END_UNTRUNCATED`;
      await env.search.updateConfig({ tool_result: { maxChars: 40 } });

      const user1 = makeUser("Check auth config in src/auth/login.ts");
      user1.meta.set(chatTypesMod.ChatTimestampField, 1_000);
      const call1 = new llmMod.AssistantMessage({
        provider: "test",
        model: "test",
        content: [
          new llmMod.ToolCallBlock({
            id: brand<ToolCallId>("tc-1"),
            name: "read_file",
            arguments: JSON.stringify({ file_path: "/repo/app/src/auth/login.ts" }),
          }),
        ],
      });
      call1.meta.set(chatTypesMod.ChatTimestampField, 2_000);
      const res1 = new llmMod.ToolResultMessage({
        toolCallId: brand<ToolCallId>("tc-1"),
        toolName: "read_file",
        content: [new llmMod.TextBlock({ text: longRawPayload })],
        isError: false,
      });
      res1.meta.set(chatTypesMod.ChatTimestampField, 3_000);
      const call2 = new llmMod.AssistantMessage({
        provider: "test",
        model: "test",
        content: [
          new llmMod.ToolCallBlock({
            id: brand<ToolCallId>("tc-2"),
            name: "run_command",
            arguments: JSON.stringify({ command: "pnpm test" }),
          }),
        ],
      });
      call2.meta.set(chatTypesMod.ChatTimestampField, 4_000);
      const res2 = new llmMod.ToolResultMessage({
        toolCallId: brand<ToolCallId>("tc-2"),
        toolName: "run_command",
        content: [new llmMod.TextBlock({ text: "Exit code 1: test failed" })],
        isError: true,
      });
      res2.meta.set(chatTypesMod.ChatTimestampField, 5_000);
      const asstAfterFail = makeAssistant({ text: "Fixed the auth test failure" });
      asstAfterFail.meta.set(chatTypesMod.ChatTimestampField, 6_000);

      ctx1.pending.push(user1, call1, res1, call2, res2, asstAfterFail);
      ctx1.commit();

      ctx2.pending.push(makeUser("Invoking session mentions auth", 7_000));
      ctx2.commit();

      await env.sqlite.flush();
      await env.search.syncAll();
      await env.sqlite.flush();

      const overview = await env.search.getOverview({
        cwd: "/repo/app/src",
        excludeSessionIds: [s2.id],
      });
      expect(overview.currentWorkspace?.workspaceId).toBe("ws-1");
      expect(overview.recentSessions).toHaveLength(1);
      expect(overview.recentSessions[0]!.sessionId).toBe(s1.id);
      expect(overview.totals.sessions).toBe(1);

      const found = await env.search.findSessions({
        sessionIdFragment: s1.id.slice(0, 8),
        scope: { excludeSessionIds: [s2.id] },
      });
      expect(found.items).toHaveLength(1);
      expect(found.items[0]!.sessionId).toBe(s1.id);

      const boolRes = await env.search.searchSessionsPage({
        query: "oauth OR auth -Invoking",
        scope: { after: 5_500, before: 6_500, excludeSessionIds: [s2.id] },
        contextLimit: 2,
      });
      expect(boolRes.items).toHaveLength(1);
      expect(boolRes.items[0]!.topHits[0]!.context?.length).toBeGreaterThan(0);

      const fallbackRes = await env.search.searchSessionsPage({
        query: "nonexistent_term auth",
        scope: { excludeSessionIds: [s2.id] },
        fallback: "or",
      });
      expect(fallbackRes.items).toHaveLength(1);

      const msgCtx = await env.search.getMessageContext({
        sessionId: s1.id,
        messageId: res2.id,
        beforeCount: 1,
        afterCount: 1,
      });
      expect(msgCtx.anchor?.messageId).toBe(res2.id);
      expect(msgCtx.messages.map((m) => m.messageId)).toEqual([call2.id, res2.id, asstAfterFail.id]);

      const pageMsgs = await env.search.getSessionMessages({
        sessionId: s1.id,
        after: 2_000,
        before: 5_000,
        limit: 10,
      });
      expect(pageMsgs.messages.length).toBeGreaterThanOrEqual(4);

      const raw = await env.search.getRawMessage({
        sessionId: s1.id,
        messageId: res1.id,
        offset: 0,
        limit: 200,
      });
      expect(raw).not.toBeNull();
      expect(raw!.text).toContain("END_UNTRUNCATED");
      expect(raw!.hasMore).toBe(false);

      const fileHist = await env.search.getFileHistory({
        filePath: "src/auth/login.ts",
      });
      expect(fileHist.items.length).toBeGreaterThanOrEqual(2);
      expect(fileHist.items[0]!.toolName).toBe("read_file");

      const failures = await env.search.getFailures({
        includeNextCount: 1,
      });
      expect(failures.items).toHaveLength(1);
      expect(failures.items[0]!.toolName).toBe("run_command");
      expect(failures.items[0]!.nextMessages).toHaveLength(1);
      expect(failures.items[0]!.nextMessages[0]!.messageId).toBe(asstAfterFail.id);
    } finally {
      await env.close();
    }
  });

  it("supports matchCase, wholeWord, and regex across FTS prefilter, bounded scan, and searchSessionHits", async () => {
    const env = await createEnv("match-options.db");
    try {
      const sCaseUpper = await env.createSession("ws-1");
      env.rename(sCaseUpper.id, "Upper Case");
      const sCaseLower = await env.createSession("ws-1");
      env.rename(sCaseLower.id, "Lower Case");
      const sWordSub = await env.createSession("ws-1");
      env.rename(sWordSub.id, "Substring");
      const sWordExact = await env.createSession("ws-1");
      env.rename(sWordExact.id, "Exact Word");

      const c1 = env.attachContext(sCaseUpper.id);
      const c2 = env.attachContext(sCaseLower.id);
      const c3 = env.attachContext(sWordSub.id);
      const c4 = env.attachContext(sWordExact.id);
      await env.scope.ready();

      c1.pending.push(makeUser("CamelToken_Alpha and CamelToken_Beta", 1000));
      c1.commit();
      c2.pending.push(makeUser("cameltoken_alpha", 2000));
      c2.commit();
      c3.pending.push(makeUser("this is nothing", 3000));
      c3.commit();
      c4.pending.push(makeUser("say hi here", 4000));
      c4.commit();
      await env.sqlite.flush();
      await env.search.syncAll();
      await env.sqlite.flush();

      const caseRes = await env.search.searchSessionsPage({
        query: "CamelToken",
        matchCase: true,
      });
      expect(caseRes.items.map((m) => m.sessionId)).toEqual([sCaseUpper.id]);

      const wordRes = await env.search.searchSessionsPage({
        query: "hi",
        wholeWord: true,
      });
      expect(wordRes.items.map((m) => m.sessionId)).toEqual([sWordExact.id]);

      const regexLit = await env.search.searchSessionsPage({
        query: "CamelToken_[A-Z]+",
        regex: true,
        matchCase: true,
      });
      expect(regexLit.items.map((m) => m.sessionId)).toEqual([sCaseUpper.id]);

      const regexNoLit = await env.search.searchSessionsPage({
        query: "\\bhi\\b",
        regex: true,
      });
      expect(regexNoLit.items.map((m) => m.sessionId)).toEqual([sWordExact.id]);

      const hits = await env.search.searchSessionHits({
        sessionId: sCaseUpper.id,
        query: "CamelToken_Beta",
        matchCase: true,
      });
      expect(hits.hits).toHaveLength(1);
      expect(hits.hits[0]!.snippet).toContain("CamelToken_Beta");
    } finally {
      await env.close();
    }
  });
});

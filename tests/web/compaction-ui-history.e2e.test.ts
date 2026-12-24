import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { brand } from "@harness/brand";
import { expect, it, vi } from "vite-plus/test";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { createOwnerMeta } from "../helpers/access.ts";

function declaresTools(request: { readonly messages: readonly object[] }): boolean {
  return request.messages.some((message) => message.constructor.name === "AddToolMessage");
}

async function createPresetSession(
  modules: Awaited<ReturnType<typeof createHarnessModules>>,
  root: ReturnType<typeof import("../../apps/web/src/server/scope.ts").createServerScope>,
  id: SessionId,
  presetId: string,
) {
  const [sessions, presetMod, modelTypes, digestMod] = await Promise.all([
    modules.load<typeof import("../../packages/session-manager/src/index.ts")>(
      "/packages/session-manager/src/index.ts",
    ),
    modules.load<typeof import("../../packages/agent-preset/src/index.ts")>(
      "/packages/agent-preset/src/index.ts",
    ),
    modules.load<typeof import("../../packages/model-selection/src/types.ts")>(
      "/packages/model-selection/src/types.ts",
    ),
    modules.load<typeof import("../../packages/session-digest/src/index.ts")>(
      "/packages/session-digest/src/index.ts",
    ),
  ]);
  const manager = root.get(sessions.SessionManager);
  await manager.create({ id, draft: true });
  const digest = manager.sessions.get(id)!.scope.get(digestMod.SessionDigestService);
  digest.set(
    presetMod.sessionPresetField,
    root.get(presetMod.AgentPresetRegistry).presets.get(presetId as never)!,
  );
  digest.set(modelTypes.sessionModelIdField, "mock" as never);
  manager.undraft(id);
  await manager.sessions.get(id)!.scope.ready();
  return manager.sessions.get(id)!.scope;
}

it(
  "projects compaction notices to transcript history, refreshes context usage, and excludes notices from outline and model history",
  { timeout: 30_000 },
  async () => {
    const modules = await createHarnessModules({
      aliases: [{ find: /^reactivity$/, replacement: resolve("apps/web/src/reactivity.ts") }],
    });
    const ownerMeta = await createOwnerMeta(modules.load);
    const dir = mkdtempSync(join(tmpdir(), "harness-compaction-ui-"));
    vi.stubEnv("HARNESS_DATA_DIR", dir);
    vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
    vi.stubEnv("HARNESS_MOCK_LLM", "0");
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
    vi.stubEnv("DEEPSEEK_API_KEY", undefined);

    try {
      const [
        web,
        chat,
        di,
        llm,
        models,
        mock,
        kimiCompaction,
        compactionNotice,
        contextUsage,
        transcriptMod,
        outlineMod,
        transportMod,
        sqliteMod,
      ] = await Promise.all([
        modules.load<typeof import("../../apps/web/src/server/scope.ts")>(
          "/apps/web/src/server/scope.ts",
        ),
        modules.load<typeof import("../../packages/chat-control/src/index.ts")>(
          "/packages/chat-control/src/index.ts",
        ),
        modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
        modules.load<typeof import("../../packages/llm/src/index.ts")>(
          "/packages/llm/src/index.ts",
        ),
        modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
          "/packages/model-provider/src/index.ts",
        ),
        modules.load<typeof import("../../packages/mock-llm/src/index.ts")>(
          "/packages/mock-llm/src/index.ts",
        ),
        modules.load<typeof import("../../packages/kimi-compaction/src/index.ts")>(
          "/packages/kimi-compaction/src/index.ts",
        ),
        modules.load<typeof import("../../packages/compaction-notice/src/index.ts")>(
          "/packages/compaction-notice/src/index.ts",
        ),
        modules.load<typeof import("../../packages/context-usage/src/index.ts")>(
          "/packages/context-usage/src/index.ts",
        ),
        modules.load<typeof import("../../packages/chat-transcript/src/index.ts")>(
          "/packages/chat-transcript/src/index.ts",
        ),
        modules.load<typeof import("../../packages/chat-outline/src/index.ts")>(
          "/packages/chat-outline/src/index.ts",
        ),
        modules.load<typeof import("../../packages/transport/src/index.ts")>(
          "/packages/transport/src/index.ts",
        ),
        modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
          "/packages/sqlite/src/index.ts",
        ),
      ]);

      const sessionId = brand<SessionId>("compaction-ui-history-session");
      const root = web.createServerScope();
      await root.ready();
      let releaseSummary: (() => void) | undefined;
      const summaryGate = new Promise<void>((resolveGate) => {
        releaseSummary = resolveGate;
      });

      const sessionScope = await createPresetSession(modules, root, sessionId, "kimi-coding-agent");
      const { Context } = await modules.load<
        typeof import("../../packages/context/src/index.ts")
      >("/packages/context/src/index.ts");
      const context = sessionScope.get(Context);
      const provider = root.get(models.ModelProviderManager).createProviderScope("mock");
      provider.provide(
        models.ModelProvider,
        di.createDescriptor(mock.ScriptedMockLlmProvider, async (ctx) => {
          if (!declaresTools(ctx.request)) {
            await summaryGate;
            return "## Summary\n- Finished initial workspace audit\n- Next: update UI view";
          }
          return `Detailed assistant explanation ${"detail ".repeat(400)}`;
        }),
      );

      const runTurn = async (text: string) => {
        const ended = sessionScope.get(chat.ChatControlService).waitForIdle();
        context.pending.push(llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] }));
        await ended;
      };

      let committedNoticeId = "";

      try {
        await runTurn(`Investigate context history ${"input ".repeat(300)}`);
        const usageBefore = sessionScope.get(contextUsage.ContextUsageService).usage.value?.total ?? 0;
        expect(usageBefore).toBeGreaterThan(0);

        const noticeService = sessionScope.get(compactionNotice.CompactionNoticeService);
        expect(noticeService.status.value).toBeNull();

        const compactPromise = sessionScope
          .get(kimiCompaction.KimiCompactionService)
          .compact(undefined, { reason: "manual" });

        await vi.waitFor(() => {
          expect(noticeService.status.value).toMatchObject({
            state: "running",
            reason: "manual",
          });
        });

        releaseSummary!();
        await compactPromise;

        expect(noticeService.status.value).toBeNull();

        const transcript = sessionScope.get(transcriptMod.ChatTranscriptService);
        const page = await transcript.loadMessages({ limit: 30 });
        const deserialized = page.entries.map(({ message }) => llm.Message.deserialize(message));
        const notices = deserialized.filter(
          (msg): msg is InstanceType<typeof compactionNotice.CompactionNoticeMessage> =>
            msg instanceof compactionNotice.CompactionNoticeMessage,
        );
        expect(notices).toHaveLength(1);
        const notice = notices[0]!;
        committedNoticeId = notice.id;

        expect(notice.reason).toBe("manual");
        expect(notice.summary).toContain("## Summary");
        expect(notice.summary).toContain("Finished initial workspace audit");
        expect(notice.summary).not.toContain("The conversation so far has been compacted");
        expect(notice.tokensBefore).toBeGreaterThan(0);
        expect(notice.tokensAfter).toBeGreaterThan(0);
        expect(notice.tokensAfter!).toBeLessThan(notice.tokensBefore!);

        // ContextUsageService updates immediately without waiting for the next turn.
        const usageAfter = sessionScope.get(contextUsage.ContextUsageService).usage.value?.total ?? 0;
        expect(usageAfter).toBeLessThan(usageBefore);

        // Turn outline only contains real UserMessage prompts, never CompactionNoticeMessage.
        const outline = await sessionScope.get(outlineMod.ChatOutlineService).loadTurnOutline();
        expect(outline).toHaveLength(1);
        expect(outline[0]?.id).not.toBe(committedNoticeId);

        // Follow-up turn must never leak CompactionNoticeMessage into model request messages.
        await runTurn("Continue with the next step");
        const scripted = provider.get(models.ModelProvider) as InstanceType<
          typeof mock.ScriptedMockLlmProvider
        >;
        const lastToolReq = scripted.requests.filter((r) => declaresTools(r.request)).at(-1)!;
        expect(
          lastToolReq.request.messages.some(
            (msg) => msg instanceof compactionNotice.CompactionNoticeMessage,
          ),
        ).toBe(false);

        // Pre-turn threshold auto-compaction commits CompactionNoticeMessage AFTER the triggering UserMessage.
        const kimiSvc = sessionScope.get(kimiCompaction.KimiCompactionService);
        vi.spyOn(kimiSvc, "shouldCompact").mockReturnValueOnce(true);
        const autoPrompt = llm.UserMessage.create({
          content: [llm.TextBlock.create({ text: "Trigger pre-turn auto compaction" })],
        });
        const autoEnded = sessionScope.get(chat.ChatControlService).waitForIdle();
        context.pending.push(autoPrompt);
        await autoEnded;

        const afterAutoPage = await transcript.loadMessages({ limit: 30 });
        const tailIds = afterAutoPage.entries.map(({ message }) =>
          llm.Message.deserialize(message),
        );
        const promptIdx = tailIds.findIndex((msg) => msg.id === autoPrompt.id);
        expect(promptIdx).toBeGreaterThanOrEqual(0);
        expect(tailIds[promptIdx + 1]).toBeInstanceOf(compactionNotice.CompactionNoticeMessage);
        expect(
          (tailIds[promptIdx + 1] as InstanceType<typeof compactionNotice.CompactionNoticeMessage>)
            .reason,
        ).toBe("threshold");
        expect(tailIds[promptIdx + 2]).toBeInstanceOf(llm.AssistantMessage);
      } finally {
        const db = root.get(sqliteMod.SqliteService);
        root.dispose();
        await db.close();
      }

      const reopened = web.createServerScope();
      await reopened.ready();
      try {
        const { SessionManager } = await modules.load<
          typeof import("../../packages/session-manager/src/index.ts")
        >("/packages/session-manager/src/index.ts");
        await reopened.get(SessionManager).sessions.get(sessionId)?.scope.ready();
        const page = (await serverCalls(reopened.get(transportMod.ServerTransport), ownerMeta).handleCall(
          "chatTranscript.loadMessages",
          [sessionId],
          { limit: 30 },
        )) as import("../../packages/chat-transcript/src/types.ts").ChatMessagesPage;
        const restored = page.entries
          .map(({ message }) => llm.Message.deserialize(message))
          .find(
            (msg): msg is InstanceType<typeof compactionNotice.CompactionNoticeMessage> =>
              msg instanceof compactionNotice.CompactionNoticeMessage &&
              msg.id === committedNoticeId,
          );
        expect(restored?.summary).toContain("Finished initial workspace audit");
      } finally {
        const db = reopened.get(sqliteMod.SqliteService);
        reopened.dispose();
        await db.close();
      }
    } finally {
      vi.unstubAllEnvs();
      await modules.close();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

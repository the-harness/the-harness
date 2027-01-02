import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brand } from "@harness/brand";
import { expect, it, vi } from "vite-plus/test";
import * as web from "../../apps/web/src/server/scope.ts";
import * as chat from "../../packages/chat-control/src/index.ts";
import * as outlineMod from "../../packages/chat-outline/src/index.ts";
import * as transcriptMod from "../../packages/chat-transcript/src/index.ts";
import * as compactionNotice from "../../packages/compaction-notice/src/index.ts";
import * as contextUsage from "../../packages/context-usage/src/index.ts";
import { Context } from "../../packages/context/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as kimiCompaction from "../../packages/kimi-compaction/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as mock from "../../packages/mock-llm/src/index.ts";
import * as models from "../../packages/model-provider/src/index.ts";
import * as sessions from "../../packages/session-manager/src/index.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import * as sqliteMod from "../../packages/sqlite/src/index.ts";
import * as transportMod from "../../packages/transport/src/index.ts";
import { ownerMeta } from "../helpers/access.ts";
import { createPresetSession } from "../helpers/preset-session.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

function declaresTools(request: { readonly messages: readonly object[] }): boolean {
  return request.messages.some((message) => message.constructor.name === "AddToolMessage");
}

it(
  "projects compaction notices to transcript history, refreshes context usage, and excludes notices from outline and model history",
  { timeout: 30_000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "harness-compaction-ui-"));
    stubServerEnv({ HARNESS_DATA_DIR: dir, HARNESS_MOCK_LLM: "0" });

    try {
      const sessionId = brand<SessionId>("compaction-ui-history-session");
      const root = web.createServerScope();
      await root.ready();
      let releaseSummary: (() => void) | undefined;
      const summaryGate = new Promise<void>((resolveGate) => {
        releaseSummary = resolveGate;
      });

      const sessionScope = await createPresetSession(root, sessionId, "kimi-coding-agent");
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
        await reopened.get(sessions.SessionManager).sessions.get(sessionId)?.scope.ready();
        const page = (await serverCalls(reopened.get(transportMod.ServerTransport), ownerMeta()).handleCall(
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
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

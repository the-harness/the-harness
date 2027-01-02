import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { brand } from "@harness/brand";
import { expect, it } from "vite-plus/test";
import * as web from "../../apps/web/src/server/scope.ts";
import { ChatControlService } from "../../packages/chat-control/src/index.ts";
import { ChatTranscriptService } from "../../packages/chat-transcript/src/index.ts";
import { Context } from "../../packages/context/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as llmSystemPrompt from "../../packages/llm-system-prompt/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as mock from "../../packages/mock-llm/src/index.ts";
import * as models from "../../packages/model-provider/src/index.ts";
import * as sessions from "../../packages/session-manager/src/index.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

it.each([
  { scenario: "cancelled recovery", stop: true },
  { scenario: "active recovery", stop: false },
])("keeps queued input with the intended run during $scenario", async ({ stop }) => {
  const artifacts = resolve("temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const directory = mkdtempSync(join(artifacts, "chat-recovery-pending-owner-"));
  stubServerEnv({ HARNESS_DATA_DIR: directory, HARNESS_WORKSPACE_ROOT: directory });
  try {
    const overflowing = "Overflow the context";
    const queued = "Accept this later input";
    const sessionId = brand<SessionId>("recovery-pending-owner");
    const readHistory = async (sessionScope: any) => {
      const page = await sessionScope.get(ChatTranscriptService).loadMessages();
      return page.entries.map(({ message }) =>
        llm.extractText(llm.Message.deserialize(message).content),
      );
    };
    const scope = web.createServerScope();
    const database = scope.get(sqlite.SqliteService);
    const summary = new mock.MockGate();
    const calls: string[] = [];
    let summarySignal: AbortSignal | undefined;
    try {
      await scope.get(sessions.SessionManager).create({
        id: sessionId,
        workspaceId: "default",
        modelId: "mock",
        presetId: "pi-coding-agent",
        title: "Recovery admission",
      });
      const user = (text: string) =>
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] });
      const sessionScope = scope.get(sessions.SessionManager).sessions.get(sessionId)?.scope!;
      const chatControl = sessionScope.get(ChatControlService);
      const history = sessionScope.get(Context);
      history.pending.push(user("An earlier question"));
      history.commit();
      history.pending.push(
        llm.AssistantMessage.create({
          provider: "mock",
          model: "mock",
          content: [llm.TextBlock.create({ text: "The earlier reply" })],
        }),
      );
      history.commit();
      const provider = scope.get(models.ModelProviderManager).createProviderScope("mock");
      provider.provide(
        models.ModelProvider,
        di.createDescriptor(mock.ScriptedMockLlmProvider, async (ctx) => {
          const systemPrompt = llmSystemPrompt.projectSystemPrompt(ctx.request.messages, false).systemPrompt;
          if (systemPrompt?.includes("context summarization assistant")) {
            summarySignal = ctx.signal;
            await summary.wait(ctx.signal);
            return "Earlier turn summary";
          }
          calls.push(ctx.lastUserText);
          if (ctx.lastUserText === overflowing) {
            return { error: { message: "maximum context window reached" }, stopReason: "error" };
          }
          return `Reply to ${ctx.lastUserText}`;
        }),
      );

      const pending = history.pending;
      // The transcript no longer streams chunk deltas; a turn ends when ChatControlService finishes.
      const run = () => chatControl.waitForIdle();
      const recovering = run();
      // A turn stopped mid-recovery leaves the queued input to be answered by a later turn.
      const replayed = recovering.then(() => run());
      pending.push(user(overflowing));
      try {
        await Promise.race([
          summary.arrived,
          recovering.then(() => {
            throw new Error("The chat run ended before reaching compaction recovery");
          }),
        ]);
        if (stop) expect(chatControl.abort()).toBe(true);
        pending.push(user(queued));
        expect(summarySignal?.aborted).not.toBe(true);
      } finally {
        summary.release();
        await recovering;
      }

      if (stop) {
        await recovering;
        expect(pending.map((message) => llm.extractText(message.content))).toEqual([overflowing, queued]);
        expect(await readHistory(sessionScope)).not.toContain(queued);
        expect(calls).toEqual([overflowing]);
        await replayed;
        expect(await readHistory(sessionScope)).toContain(`Reply to ${queued}`);
      } else {
        await recovering;
      }
      expect(pending).toHaveLength(0);
      expect(calls).toEqual([overflowing, queued]);
    } finally {
      scope.dispose();
      await database.close();
    }

    const reopened = web.createServerScope();
    const reopenedDatabase = reopened.get(sqlite.SqliteService);
    try {
      const history = await readHistory(reopened.get(sessions.SessionManager).sessions.get(sessionId)?.scope!);
      expect(history.filter((text) => text === queued)).toHaveLength(1);
      expect(history.at(-1)).toBe(`Reply to ${queued}`);
    } finally {
      reopened.dispose();
      await reopenedDatabase.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

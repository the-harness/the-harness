import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { brand } from "@harness/brand";
import { expect, it, vi } from "vite-plus/test";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it.each([
  { scenario: "cancelled recovery", stop: true },
  { scenario: "active recovery", stop: false },
])("keeps queued input with the intended run during $scenario", async ({ stop }) => {
  const artifacts = resolve("temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const directory = mkdtempSync(join(artifacts, "chat-recovery-pending-owner-"));
  const modules = await createHarnessModules();
  vi.stubEnv("HARNESS_DATA_DIR", directory);
  vi.stubEnv("HARNESS_WORKSPACE_ROOT", directory);
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);
  try {
    const [web, chat, di, llm, models, mock, sqlite, sessions] = await Promise.all([
      modules.load<typeof import("../../apps/web/src/server/scope.ts")>(
        "/apps/web/src/server/scope.ts",
      ),
      modules.load<typeof import("../../packages/chat-control/src/index.ts")>(
        "/packages/chat-control/src/index.ts",
      ),
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
        "/packages/model-provider/src/index.ts",
      ),
      modules.load<typeof import("../../packages/mock-llm/src/index.ts")>(
        "/packages/mock-llm/src/index.ts",
      ),
      modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
        "/packages/sqlite/src/index.ts",
      ),
      modules.load<typeof import("../../packages/session-manager/src/index.ts")>(
        "/packages/session-manager/src/index.ts",
      ),
    ]);
    const overflowing = "Overflow the context";
    const queued = "Accept this later input";
    const sessionId = brand<SessionId>("recovery-pending-owner");
    const { ChatTranscriptService } = await modules.load<
      typeof import("../../packages/chat-transcript/src/index.ts")
    >("/packages/chat-transcript/src/index.ts");
    const readHistory = async (sessionScope: any) => {
      const page = await sessionScope.get(ChatTranscriptService).loadMessages();
      return page.messages.map((message) =>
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
      const { ChatControlService } = await modules.load<typeof import("../../packages/chat-control/src/index.ts")>("/packages/chat-control/src/index.ts");
      const { ChatTranscriptService } = await modules.load<typeof import("../../packages/chat-transcript/src/index.ts")>("/packages/chat-transcript/src/index.ts");
      const chatControl = sessionScope.get(ChatControlService);
      const transcript = sessionScope.get(ChatTranscriptService);
      const { Context } = await modules.load<typeof import("../../packages/context/src/index.ts")>("/packages/context/src/index.ts");
      const history = sessionScope.get(Context);
      history.pending.messages.push(user("An earlier question"));
      history.batch();
      history.pending.messages.push(
        llm.AssistantMessage.create({
          provider: "mock",
          model: "mock",
          content: [llm.TextBlock.create({ text: "The earlier reply" })],
        }),
      );
      history.batch();
      const provider = scope.get(models.ModelProviderManager).createProviderScope("mock");
      provider.provide(
        (await modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts")).ModelProvider,
        di.createDescriptor(mock.ScriptedMockLlmProvider, async (ctx) => {
          if (ctx.request.systemPrompt?.includes("context summarization assistant")) {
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

      const pending = history.pending.messages;
      const run = async () => {
        const events = [];
        for await (const event of transcript.subscribe()) {
          if (event.type === "run_end") break;
          events.push(event);
        }
        expect(events.filter((event) => event.type === "error")).toEqual([]);
        return events.flatMap((event) =>
          event.type === "chunk" && event.chunk.$variants.includes("core:llm:chunk-text-delta")
            ? [event.chunk["delta"] as string]
            : [],
        );
      };
      const reply = (text: string) => [`Reply to ${text}`];
      pending.push(user(overflowing));
      const recovering = run();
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
        expect(await recovering).toEqual([]);
        expect(pending.map((message) => llm.extractText(message.content))).toEqual([overflowing, queued]);
        expect(await readHistory(sessionScope)).not.toContain(queued);
        expect(calls).toEqual([overflowing]);
        expect(await run()).toEqual(reply(queued));
      } else {
        expect(await recovering).toEqual(reply(queued));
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
    vi.unstubAllEnvs();
    await modules.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it.each([
  { scenario: "cancelled recovery", stop: true },
  { scenario: "active recovery", stop: false },
])("keeps queued input with the intended run during $scenario", async ({ stop }) => {
  const artifacts = resolve("temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const directory = mkdtempSync(join(artifacts, "chat-recovery-pending-owner-"));
  const modules = await createHarnessModules();
  vi.stubEnv("HARNESS_CHAT_DB", join(directory, "harness.sqlite"));
  vi.stubEnv("HARNESS_WORKSPACE_ROOT", directory);
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);
  try {
    const [web, chat, catalog, di, llm, models, mock, sqlite, sessions] = await Promise.all([
      modules.load<typeof import("../../apps/web/src/server/scope.ts")>(
        "/apps/web/src/server/scope.ts",
      ),
      modules.load<typeof import("../../packages/chat-session/src/index.ts")>(
        "/packages/chat-session/src/index.ts",
      ),
      modules.load<typeof import("../../packages/session-catalog/src/index.ts")>(
        "/packages/session-catalog/src/index.ts",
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
    const sessionId = "recovery-pending-owner";
    const readHistory = async (service: InstanceType<typeof chat.ChatSession>) => {
      const page = await service.loadMessages();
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
      scope.get(catalog.SessionCatalog).create({
        id: sessionId,
        workspaceId: "default",
        presetId: "pi-coding-agent",
      });
      scope.get(catalog.SessionCatalog).rename(sessionId, "Recovery admission");
      const user = (text: string) =>
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] });
      const service = scope.get(sessions.SessionManager).get(sessionId)!.get(chat.ChatSession);
      const history = service.context;
      history.pending.push(user("An earlier question"));
      history.batch();
      history.pending.push(
        llm.AssistantMessage.create({
          provider: "mock",
          model: "mock",
          content: [llm.TextBlock.create({ text: "The earlier reply" })],
        }),
      );
      history.batch();
      const provider = scope.get(models.ModelProviderManager).create({ id: "mock" });
      provider.provide(
        llm.LlmProvider,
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

      const pending = service.pending.items;
      const run = async () => {
        const events = await Array.fromAsync(service.stream({ modelId: "mock" }));
        expect(events.filter((event) => event.type === "error")).toEqual([]);
        return events.flatMap((event) =>
          event.type === "chunk" && event.chunk.type === "text_delta" ? [event.chunk.delta] : [],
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
        if (stop) expect(service.abort()).toBe(true);
        pending.push(user(queued));
        expect(summarySignal?.aborted).not.toBe(true);
      } finally {
        summary.release();
        await recovering;
      }

      if (stop) {
        expect(await recovering).toEqual([]);
        expect(pending.map((message) => llm.extractText(message.content))).toEqual([overflowing, queued]);
        expect(await readHistory(service)).not.toContain(queued);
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
      const history = await readHistory(reopened.get(sessions.SessionManager).get(sessionId)!.get(chat.ChatSession));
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

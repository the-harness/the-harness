import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("restores the Kimi compaction slice from a persisted session", async () => {
  const modules = await createHarnessModules();
  const dir = mkdtempSync(join(tmpdir(), "kimi-compaction-"));
  vi.stubEnv("HARNESS_CHAT_DB", join(dir, "chat.db"));
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("HARNESS_MOCK_LLM", "0");
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);
  const [web, chat, di, llm, models, mock, catalog, sessions] = await Promise.all([
    modules.load<typeof import("../../apps/web/src/server/scope.ts")>(
      "/apps/web/src/server/scope.ts",
    ),
    modules.load<typeof import("../../packages/chat-session/src/index.ts")>(
      "/packages/chat-session/src/index.ts",
    ),
    modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
    modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
    modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
      "/packages/model-provider/src/index.ts",
    ),
    modules.load<typeof import("../../packages/mock-llm/src/index.ts")>(
      "/packages/mock-llm/src/index.ts",
    ),
    modules.load<typeof import("../../packages/session-catalog/src/index.ts")>(
      "/packages/session-catalog/src/index.ts",
    ),
    modules.load<typeof import("../../packages/session-manager/src/index.ts")>(
      "/packages/session-manager/src/index.ts",
    ),
  ]);
  const sessionId = "kimi-compaction-restore";
  const handler = async (ctx: {
    tools: readonly unknown[];
    sessionCallIndex: number;
    toolCall(name: string, args: Record<string, unknown>): void;
  }) => {
    if (ctx.tools.length === 0) return "The compacted summary of the probe task.";
    if (ctx.sessionCallIndex < 6) {
      ctx.toolCall("Bash", { command: `printf 'step-${String(ctx.sessionCallIndex)}'` });
      return "";
    }
    return "Done";
  };
  const runOnce = async (db: string) => {
    vi.stubEnv("HARNESS_CHAT_DB", db);
    const root = web.createServerScope();
    root.get(catalog.SessionCatalog).create({ id: sessionId, workspaceId: "fixture" });
    const session = root.get(sessions.SessionManager).get(sessionId)!.get(chat.ChatSession);
    const provider = root.get(models.ModelProviderManager).create({ id: "mock" });
    provider.provide(
      llm.LlmProvider,
      di.createDescriptor(mock.ScriptedMockLlmProvider, {
        defaultContextWindow: 2_000,
        handler,
      }),
    );
    session.pending.items.push(
      llm.UserMessage.create({
        content: [llm.TextBlock.create({ text: `First request ${"alpha ".repeat(20_000)}` })],
      }),
    );
    for await (const _event of session.stream({
      modelId: "mock",
      presetId: "kimi-coding-agent",
    })) {
      // Drain.
    }
    return { root, provider, llm };
  };
  try {
    const first = await runOnce(join(dir, "chat.db"));
    first.root.dispose();
    const second = await runOnce(join(dir, "chat.db"));
    try {
      const scripted = second.provider.get(llm.LlmProvider) as InstanceType<
        typeof mock.ScriptedMockLlmProvider
      >;
      const requests = scripted.requests.filter((record) => (record.request.tools ?? []).length > 0);
      const texts = (requests.at(-1)?.request.messages ?? []).map((message) =>
        "content" in message && Array.isArray(message.content)
          ? llm.extractText(message.content as never)
          : "",
      );
      console.log("RESTORED SUMMARY", textSummary(texts));
      expect(textSummary(texts)).toContain("## Context Recovery");
    } finally {
      second.root.dispose();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function textSummary(texts: readonly string[]): string {
  const summary = texts.find((text) =>
    text.startsWith("The conversation so far has been compacted"),
  );
  return summary ?? texts.join("\n").slice(0, 200);
}

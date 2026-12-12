import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brand } from "@harness/brand";
import { expect, it, vi } from "vite-plus/test";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("restores the Kimi compaction slice from a persisted session", async () => {
  const modules = await createHarnessModules();
  const dir = mkdtempSync(join(tmpdir(), "kimi-compaction-"));
  vi.stubEnv("HARNESS_DATA_DIR", dir);
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("HARNESS_MOCK_LLM", "0");
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);
  const [web, chat, di, llm, models, mock, sessions] = await Promise.all([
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
    modules.load<typeof import("../../packages/session-manager/src/index.ts")>(
      "/packages/session-manager/src/index.ts",
    ),
  ]);
  const sessionId = brand<SessionId>("kimi-compaction-restore");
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
  const runOnce = async (dataDir: string) => {
    vi.stubEnv("HARNESS_DATA_DIR", dataDir);
    const root = web.createServerScope();
    await root.get(sessions.SessionManager).create({ id: sessionId, workspaceId: "fixture", modelId: "mock", presetId: "kimi-coding-agent" });
    const sessionScope = root.get(sessions.SessionManager).sessions.get(sessionId)?.scope!;
    const { ChatTranscriptService } = await modules.load<typeof import("../../packages/chat-transcript/src/index.ts")>("/packages/chat-transcript/src/index.ts");
    const { Context } = await modules.load<typeof import("../../packages/context/src/index.ts")>("/packages/context/src/index.ts");
    const provider = root.get(models.ModelProviderManager).createProviderScope("mock");
    provider.provide(
      (await modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts")).ModelProvider,
      di.createDescriptor(mock.ScriptedMockLlmProvider, {
        defaultContextWindow: 2_000,
        handler,
      }),
    );
    sessionScope.get(Context).pending.messages.push(
      llm.UserMessage.create({
        content: [llm.TextBlock.create({ text: `First request ${"alpha ".repeat(20_000)}` })],
      }),
    );
    for await (const event of sessionScope.get(ChatTranscriptService).subscribe()) {
      if (event.type === "run_end") break;
    }
    return { root, provider, llm };
  };
  try {
    const first = await runOnce(dir);
    first.root.dispose();
    const second = await runOnce(dir);
    try {
      const scripted = second.provider.get((await modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts")).ModelProvider) as InstanceType<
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

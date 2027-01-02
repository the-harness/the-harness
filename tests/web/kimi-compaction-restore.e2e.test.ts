import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brand } from "@harness/brand";
import { expect, it, vi } from "vite-plus/test";
import * as web from "../../apps/web/src/server/scope.ts";
import * as chat from "../../packages/chat-control/src/index.ts";
import { Context } from "../../packages/context/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as mock from "../../packages/mock-llm/src/index.ts";
import * as models from "../../packages/model-provider/src/index.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { createPresetSession } from "../helpers/preset-session.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

// Tool declarations reach the model as AddToolMessage entries, not request.tools.
function declaresTools(request: { readonly messages: readonly object[] }): boolean {
  return request.messages.some((message) => message.constructor.name === "AddToolMessage");
}

it("restores the Kimi compaction slice from a persisted session", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kimi-compaction-"));
  stubServerEnv({ HARNESS_DATA_DIR: dir, HARNESS_MOCK_LLM: "0" });
  const sessionId = brand<SessionId>("kimi-compaction-restore");
  const handler = async (ctx: {
    tools: readonly unknown[];
    sessionCallIndex: number;
    toolCall(name: string, args: Record<string, unknown>): void;
  }) => {
    if (!declaresTools(ctx.request)) return "The compacted summary of the probe task.";
    if (ctx.sessionCallIndex < 6) {
      ctx.toolCall("Bash", { command: `printf 'step-${String(ctx.sessionCallIndex)}'` });
      return "";
    }
    return "Done";
  };
  const runOnce = async (dataDir: string) => {
    vi.stubEnv("HARNESS_DATA_DIR", dataDir);
    const root = web.createServerScope();
    await root.ready();
    const sessionScope = await createPresetSession(root, sessionId, "kimi-coding-agent");
    const provider = root.get(models.ModelProviderManager).createProviderScope("mock");
    provider.provide(
      models.ModelProvider,
      di.createDescriptor(mock.ScriptedMockLlmProvider, {
        defaultContextWindow: 2_000,
        handler,
      }),
    );
    const ended = sessionScope.get(chat.ChatControlService).waitForIdle();
    sessionScope.get(Context).pending.push(
      llm.UserMessage.create({
        content: [llm.TextBlock.create({ text: `First request ${"alpha ".repeat(20_000)}` })],
      }),
    );
    await ended;
    return { root, provider, llm };
  };
  try {
    const first = await runOnce(dir);
    first.root.dispose();
    const second = await runOnce(dir);
    try {
      const scripted = second.provider.get(models.ModelProvider) as InstanceType<
        typeof mock.ScriptedMockLlmProvider
      >;
      const requests = scripted.requests.filter((record) => declaresTools(record.request));
      const texts = (requests.at(-1)?.request.messages ?? []).map((message) =>
        "content" in message && Array.isArray(message.content)
          ? llm.extractText(message.content as never)
          : "",
      );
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

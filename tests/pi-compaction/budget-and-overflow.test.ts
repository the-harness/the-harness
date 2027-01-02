import { brand } from "@harness/brand";
import { describe, expect, it } from "vite-plus/test";
import * as contextMod from "../../packages/context/src/index.ts";
import * as contextSizeMod from "../../packages/context-size/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as treeMod from "../../packages/linked-tree/src/index.ts";
import * as llmMod from "../../packages/llm/src/index.ts";
import * as modelMod from "../../packages/model/src/index.ts";
import * as modelSelectionMod from "../../packages/model-selection/src/index.ts";
import * as piCompactionMod from "../../packages/pi-compaction/src/index.ts";
import * as piPromptMod from "../../packages/pi-prompt/src/prompt.ts";
import * as sqliteMod from "../../packages/sqlite/src/index.ts";
import * as thePromptMod from "../../packages/the-prompt/src/prompt.ts";

function makeModelInfo(contextWindow: number, maxOutputTokens: number): modelMod.LlmModelInfo {
  const info = new modelMod.LlmModelInfo();
  info.set(modelMod.ModelIdField, brand<modelMod.ModelId>("test-model"));
  info.set(modelMod.ModelProviderField, brand<modelMod.ModelProviderId>("test-provider"));
  info.set(modelMod.ModelNameField, "Test Model");
  info.set(modelMod.ModelContextWindowField, contextWindow);
  info.set(modelMod.ModelMaxTokensField, maxOutputTokens);
  return info;
}

describe("resolveCompactionBudget", () => {
  for (const [label, Service] of [
    ["ThePromptService", thePromptMod.ThePromptService],
    ["PiPromptService", piPromptMod.PiPromptService],
  ] as const) {
    it(`${label} subtracts ModelMaxTokensField and COMPACTION_RESERVE_TOKENS from ModelContextWindowField`, async () => {
      const modelInfo = makeModelInfo(1_048_576, 32_768);
      const scope = di.Scope.createRoot();
      class FakeModelSelection {
        get model(): modelMod.LlmModelInfo {
          return modelInfo;
        }
      }
      Object.setPrototypeOf(
        FakeModelSelection.prototype,
        modelSelectionMod.ModelSelectionService.prototype,
      );
      Object.setPrototypeOf(FakeModelSelection, modelSelectionMod.ModelSelectionService);

      scope.provideAll([
        di.createDescriptor(sqliteMod.SqliteService, { path: ":memory:" }),
        treeMod.LinkedTree,
        contextMod.Context,
        [
          modelSelectionMod.ModelSelectionService,
          FakeModelSelection as unknown as typeof modelSelectionMod.ModelSelectionService,
        ],
        Service,
      ]);

      try {
        await scope.ready();
        const prompt = scope.get(Service);
        const inputLimit = 1_048_576 - 32_768;
        expect(prompt.resolveCompactionBudget()).toBe(
          Math.min(Math.floor(inputLimit * 0.85), inputLimit - 16_384),
        );

        // Tiny window where reserve exceeds inputLimit falls back to 80% of inputLimit.
        modelInfo.set(modelMod.ModelContextWindowField, 32_768);
        modelInfo.set(modelMod.ModelMaxTokensField, 16_384);
        expect(prompt.resolveCompactionBudget()).toBe(Math.floor(16_384 * 0.8));

        // Unknown/zero context window returns undefined.
        modelInfo.set(modelMod.ModelContextWindowField, 0);
        expect(prompt.resolveCompactionBudget()).toBeUndefined();
      } finally {
        scope.dispose();
      }
    });
  }
});

describe("PiCompactionService overflow summarization trimming", () => {
  it("drops oldest messages in defaultSummarize when input exceeds contextWindow - maxOutputTokens - 8192", async () => {
    const modelInfo = makeModelInfo(20_000, 4_000);
    // Safe summarization budget = 20_000 - 4_000 - 8_192 = 7_808 tokens.
    let capturedMessages: readonly llmMod.Message[] = [];

    const modelScope = di.Scope.createRoot();
    class FakeModelService {
      stream(request: modelMod.ModelServiceRequest): llmMod.LlmStream {
        capturedMessages = request.messages;
        const resultMsg = llmMod.AssistantMessage.create({
          provider: "test-provider",
          model: "test-model",
          content: [llmMod.TextBlock.create({ text: "Compacted summary." })],
        });
        const response: llmMod.LlmStreamResult = {
          message: resultMsg,
          usage: { inputTokens: 100, outputTokens: 20 },
          stopReason: "stop",
        };
        return {
          async *[Symbol.asyncIterator]() {},
          async result() {
            return response;
          },
        } as unknown as llmMod.LlmStream;
      }
    }
    Object.setPrototypeOf(FakeModelService.prototype, modelMod.ModelService.prototype);
    Object.setPrototypeOf(FakeModelService, modelMod.ModelService);
    modelScope.provideAll([
      [modelMod.ModelService, FakeModelService as unknown as typeof modelMod.ModelService],
    ]);

    const scope = di.Scope.createRoot();
    class FakeModelSelection {
      get current(): modelMod.ModelId {
        return brand<modelMod.ModelId>("test-model");
      }
      get model(): modelMod.LlmModelInfo {
        return modelInfo;
      }
      get modelScope(): di.Scope {
        return modelScope;
      }
    }
    Object.setPrototypeOf(
      FakeModelSelection.prototype,
      modelSelectionMod.ModelSelectionService.prototype,
    );
    Object.setPrototypeOf(FakeModelSelection, modelSelectionMod.ModelSelectionService);

    class FakeContextSize {
      sizeOf(msg: llmMod.Message): number {
        const text = msg instanceof llmMod.ContentMessage ? llmMod.extractText(msg.content) : "";
        return text.startsWith("msg-") ? 4_000 : 10;
      }
      contextSize(msgs: readonly llmMod.Message[]): number {
        return msgs.reduce((sum, m) => sum + this.sizeOf(m), 0);
      }
    }
    Object.setPrototypeOf(FakeContextSize.prototype, contextSizeMod.ContextSizeService.prototype);
    Object.setPrototypeOf(FakeContextSize, contextSizeMod.ContextSizeService);

    scope.provideAll([
      di.createDescriptor(sqliteMod.SqliteService, { path: ":memory:" }),
      treeMod.LinkedTree,
      contextMod.Context,
      [
        contextSizeMod.ContextSizeService,
        FakeContextSize as unknown as typeof contextSizeMod.ContextSizeService,
      ],
      [
        modelSelectionMod.ModelSelectionService,
        FakeModelSelection as unknown as typeof modelSelectionMod.ModelSelectionService,
      ],
      piCompactionMod.PiCompactionService,
    ]);

    try {
      await modelScope.ready();
      await scope.ready();
      const context = scope.get(contextMod.Context);
      const compaction = scope.get(piCompactionMod.PiCompactionService);

      // Commit 4 messages of 4_000 tokens each (16_000 total > 7_808 safe budget).
      const m0 = llmMod.UserMessage.create({
        content: [llmMod.TextBlock.create({ text: "msg-0" })],
      });
      const m1 = llmMod.UserMessage.create({
        content: [llmMod.TextBlock.create({ text: "msg-1" })],
      });
      const m2 = llmMod.UserMessage.create({
        content: [llmMod.TextBlock.create({ text: "msg-2" })],
      });
      const m3 = llmMod.UserMessage.create({
        content: [llmMod.TextBlock.create({ text: "msg-3" })],
      });
      context.commit([m0, m1, m2, m3]);

      const slice = await compaction.compact(3, { reason: "overflow" });
      expect(slice).toBeDefined();

      const bodyTexts = capturedMessages
        .slice(1, -1) // strip system prompt and trailing summarization instruction
        .filter((m): m is llmMod.ContentMessage => m instanceof llmMod.ContentMessage)
        .map((m) => llmMod.extractText(m.content));

      // Only the most recent message (4_000 <= 7_808) fits; msg-2 would push total to 8_000 > 7_808.
      expect(bodyTexts).toEqual(["msg-3"]);
    } finally {
      scope.dispose();
      modelScope.dispose();
    }
  });

  it("progressively drops oldest 25% and retries when summarization hits ContextOverflowErrorInfo", async () => {
    const modelInfo = makeModelInfo(1_000_000, 32_768);
    const attempts: string[][] = [];

    const modelScope = di.Scope.createRoot();
    class FakeModelService {
      stream(request: modelMod.ModelServiceRequest): llmMod.LlmStream {
        const body = request.messages
          .slice(1, -1)
          .filter((m): m is llmMod.ContentMessage => m instanceof llmMod.ContentMessage)
          .map((m) => llmMod.extractText(m.content));
        attempts.push(body);
        const shouldFail = body.length > 2;
        const resultMsg = llmMod.AssistantMessage.create({
          provider: "test-provider",
          model: "test-model",
          content: [
            llmMod.TextBlock.create({
              text: shouldFail ? "" : "Compacted after retry.",
            }),
          ],
        });
        const response: llmMod.LlmStreamResult = shouldFail
          ? {
              message: resultMsg,
              usage: { inputTokens: 0, outputTokens: 0 },
              stopReason: "error",
              error: llmMod.ContextOverflowErrorInfo.create({
                message: "This model's maximum context length is 1000000 tokens.",
              }),
            }
          : {
              message: resultMsg,
              usage: { inputTokens: 50, outputTokens: 10 },
              stopReason: "stop",
            };
        return {
          async *[Symbol.asyncIterator]() {},
          async result() {
            return response;
          },
        } as unknown as llmMod.LlmStream;
      }
    }
    Object.setPrototypeOf(FakeModelService.prototype, modelMod.ModelService.prototype);
    Object.setPrototypeOf(FakeModelService, modelMod.ModelService);
    modelScope.provideAll([
      [modelMod.ModelService, FakeModelService as unknown as typeof modelMod.ModelService],
    ]);

    const scope = di.Scope.createRoot();
    class FakeModelSelection {
      get current(): modelMod.ModelId {
        return brand<modelMod.ModelId>("test-model");
      }
      get model(): modelMod.LlmModelInfo {
        return modelInfo;
      }
      get modelScope(): di.Scope {
        return modelScope;
      }
    }
    Object.setPrototypeOf(
      FakeModelSelection.prototype,
      modelSelectionMod.ModelSelectionService.prototype,
    );
    Object.setPrototypeOf(FakeModelSelection, modelSelectionMod.ModelSelectionService);

    class FakeContextSize {
      // Severely underestimate size so trimMessagesForSummary passes all 4 messages on attempt 0.
      sizeOf(): number {
        return 10;
      }
      contextSize(): number {
        return 40;
      }
    }
    Object.setPrototypeOf(FakeContextSize.prototype, contextSizeMod.ContextSizeService.prototype);
    Object.setPrototypeOf(FakeContextSize, contextSizeMod.ContextSizeService);

    scope.provideAll([
      di.createDescriptor(sqliteMod.SqliteService, { path: ":memory:" }),
      treeMod.LinkedTree,
      contextMod.Context,
      [
        contextSizeMod.ContextSizeService,
        FakeContextSize as unknown as typeof contextSizeMod.ContextSizeService,
      ],
      [
        modelSelectionMod.ModelSelectionService,
        FakeModelSelection as unknown as typeof modelSelectionMod.ModelSelectionService,
      ],
      piCompactionMod.PiCompactionService,
    ]);

    try {
      await modelScope.ready();
      await scope.ready();
      const context = scope.get(contextMod.Context);
      const compaction = scope.get(piCompactionMod.PiCompactionService);
      context.commit([
        llmMod.UserMessage.create({ content: [llmMod.TextBlock.create({ text: "msg-0" })] }),
        llmMod.UserMessage.create({ content: [llmMod.TextBlock.create({ text: "msg-1" })] }),
        llmMod.UserMessage.create({ content: [llmMod.TextBlock.create({ text: "msg-2" })] }),
        llmMod.UserMessage.create({ content: [llmMod.TextBlock.create({ text: "msg-3" })] }),
      ]);

      const slice = await compaction.compact(3, { reason: "overflow" });
      expect(slice).toBeDefined();
      // Attempt 0: [msg-0, msg-1, msg-2, msg-3] -> overflow (drop 1)
      // Attempt 1: [msg-1, msg-2, msg-3] -> overflow (drop 1)
      // Attempt 2: [msg-2, msg-3] -> success!
      expect(attempts).toEqual([
        ["msg-0", "msg-1", "msg-2", "msg-3"],
        ["msg-1", "msg-2", "msg-3"],
        ["msg-2", "msg-3"],
      ]);
    } finally {
      scope.dispose();
      modelScope.dispose();
    }
  });

  it("drops orphaned leading ToolResultMessages when trimming cuts between tool_use and tool_result", async () => {
    const modelInfo = makeModelInfo(20_000, 4_000);
    // Safe summarization budget = min(12_000, 7_808) = 7_808 tokens.
    let capturedBody: readonly llmMod.Message[] = [];

    const modelScope = di.Scope.createRoot();
    class FakeModelService {
      stream(request: modelMod.ModelServiceRequest): llmMod.LlmStream {
        capturedBody = request.messages.slice(1, -1);
        const resultMsg = llmMod.AssistantMessage.create({
          provider: "test-provider",
          model: "test-model",
          content: [llmMod.TextBlock.create({ text: "Compacted safely." })],
        });
        const response: llmMod.LlmStreamResult = {
          message: resultMsg,
          usage: { inputTokens: 50, outputTokens: 10 },
          stopReason: "stop",
        };
        return {
          async *[Symbol.asyncIterator]() {},
          async result() {
            return response;
          },
        } as unknown as llmMod.LlmStream;
      }
    }
    Object.setPrototypeOf(FakeModelService.prototype, modelMod.ModelService.prototype);
    Object.setPrototypeOf(FakeModelService, modelMod.ModelService);
    modelScope.provideAll([
      [modelMod.ModelService, FakeModelService as unknown as typeof modelMod.ModelService],
    ]);

    const scope = di.Scope.createRoot();
    class FakeModelSelection {
      get current(): modelMod.ModelId {
        return brand<modelMod.ModelId>("test-model");
      }
      get model(): modelMod.LlmModelInfo {
        return modelInfo;
      }
      get modelScope(): di.Scope {
        return modelScope;
      }
    }
    Object.setPrototypeOf(
      FakeModelSelection.prototype,
      modelSelectionMod.ModelSelectionService.prototype,
    );
    Object.setPrototypeOf(FakeModelSelection, modelSelectionMod.ModelSelectionService);

    class FakeContextSize {
      sizeOf(msg: llmMod.Message): number {
        if (msg instanceof llmMod.AssistantMessage) return 5_000;
        if (msg instanceof llmMod.ToolResultMessage) return 2_000;
        return 2_000;
      }
      contextSize(msgs: readonly llmMod.Message[]): number {
        return msgs.reduce((sum, m) => sum + this.sizeOf(m), 0);
      }
    }
    Object.setPrototypeOf(FakeContextSize.prototype, contextSizeMod.ContextSizeService.prototype);
    Object.setPrototypeOf(FakeContextSize, contextSizeMod.ContextSizeService);

    scope.provideAll([
      di.createDescriptor(sqliteMod.SqliteService, { path: ":memory:" }),
      treeMod.LinkedTree,
      contextMod.Context,
      [
        contextSizeMod.ContextSizeService,
        FakeContextSize as unknown as typeof contextSizeMod.ContextSizeService,
      ],
      [
        modelSelectionMod.ModelSelectionService,
        FakeModelSelection as unknown as typeof modelSelectionMod.ModelSelectionService,
      ],
      piCompactionMod.PiCompactionService,
    ]);

    try {
      await modelScope.ready();
      await scope.ready();
      const context = scope.get(contextMod.Context);
      const compaction = scope.get(piCompactionMod.PiCompactionService);
      const callId = brand<llmMod.ToolCallId>("call-1");
      const assistantWithCall = llmMod.AssistantMessage.create({
        provider: "test-provider",
        model: "test-model",
        content: [llmMod.ToolCallBlock.create({ id: callId, name: "run_code", arguments: "{}" })],
      });
      const orphanedToolResult = llmMod.ToolResultMessage.create({
        toolCallId: callId,
        toolName: "run_code",
        content: [llmMod.TextBlock.create({ text: "tool output" })],
      });
      const finalUser = llmMod.UserMessage.create({
        content: [llmMod.TextBlock.create({ text: "final-user" })],
      });
      // Reverse walk keeps finalUser (2_000) + orphanedToolResult (2_000) = 4_000,
      // then stops before assistantWithCall (5_000 -> 9_000 > 7_808).
      // dropLeadingToolResults must strip orphanedToolResult so messages[0] is finalUser.
      context.commit([assistantWithCall, orphanedToolResult, finalUser]);

      const slice = await compaction.compact(2, { reason: "overflow" });
      expect(slice).toBeDefined();
      expect(capturedBody[0] instanceof llmMod.ToolResultMessage).toBe(false);
      expect(
        capturedBody.map((m) =>
          m instanceof llmMod.ContentMessage ? llmMod.extractText(m.content) : "",
        ),
      ).toEqual(["final-user"]);
    } finally {
      scope.dispose();
      modelScope.dispose();
    }
  });

  it("strips interior orphaned tool results and unanswered tool calls while preserving valid pairs", async () => {
    const modelInfo = makeModelInfo(1_000_000, 32_768);
    let capturedBody: readonly llmMod.Message[] = [];

    const modelScope = di.Scope.createRoot();
    class FakeModelService {
      stream(request: modelMod.ModelServiceRequest): llmMod.LlmStream {
        capturedBody = request.messages.slice(1, -1);
        const resultMsg = llmMod.AssistantMessage.create({
          provider: "test-provider",
          model: "test-model",
          content: [llmMod.TextBlock.create({ text: "Compacted with valid pairs." })],
        });
        const response: llmMod.LlmStreamResult = {
          message: resultMsg,
          usage: { inputTokens: 50, outputTokens: 10 },
          stopReason: "stop",
        };
        return {
          async *[Symbol.asyncIterator]() {},
          async result() {
            return response;
          },
        } as unknown as llmMod.LlmStream;
      }
    }
    Object.setPrototypeOf(FakeModelService.prototype, modelMod.ModelService.prototype);
    Object.setPrototypeOf(FakeModelService, modelMod.ModelService);
    modelScope.provideAll([
      [modelMod.ModelService, FakeModelService as unknown as typeof modelMod.ModelService],
    ]);

    const scope = di.Scope.createRoot();
    class FakeModelSelection {
      get current(): modelMod.ModelId {
        return brand<modelMod.ModelId>("test-model");
      }
      get model(): modelMod.LlmModelInfo {
        return modelInfo;
      }
      get modelScope(): di.Scope {
        return modelScope;
      }
    }
    Object.setPrototypeOf(
      FakeModelSelection.prototype,
      modelSelectionMod.ModelSelectionService.prototype,
    );
    Object.setPrototypeOf(FakeModelSelection, modelSelectionMod.ModelSelectionService);

    class FakeContextSize {
      sizeOf(): number {
        return 100;
      }
      contextSize(msgs: readonly llmMod.Message[]): number {
        return msgs.length * 100;
      }
    }
    Object.setPrototypeOf(FakeContextSize.prototype, contextSizeMod.ContextSizeService.prototype);
    Object.setPrototypeOf(FakeContextSize, contextSizeMod.ContextSizeService);

    scope.provideAll([
      di.createDescriptor(sqliteMod.SqliteService, { path: ":memory:" }),
      treeMod.LinkedTree,
      contextMod.Context,
      [
        contextSizeMod.ContextSizeService,
        FakeContextSize as unknown as typeof contextSizeMod.ContextSizeService,
      ],
      [
        modelSelectionMod.ModelSelectionService,
        FakeModelSelection as unknown as typeof modelSelectionMod.ModelSelectionService,
      ],
      piCompactionMod.PiCompactionService,
    ]);

    try {
      await modelScope.ready();
      await scope.ready();
      const context = scope.get(contextMod.Context);
      const compaction = scope.get(piCompactionMod.PiCompactionService);

      const validId = brand<llmMod.ToolCallId>("call-valid");
      const orphanId = brand<llmMod.ToolCallId>("call-orphan");
      const unansweredId = brand<llmMod.ToolCallId>("call-unanswered");

      const validAssistant = llmMod.AssistantMessage.create({
        provider: "test-provider",
        model: "test-model",
        content: [
          llmMod.TextBlock.create({ text: "calling valid" }),
          llmMod.ToolCallBlock.create({ id: validId, name: "run_code", arguments: "{}" }),
          llmMod.ToolCallBlock.create({ id: unansweredId, name: "run_code", arguments: "{}" }),
        ],
      });
      const validResult = llmMod.ToolResultMessage.create({
        toolCallId: validId,
        toolName: "run_code",
        content: [llmMod.TextBlock.create({ text: "valid-output" })],
      });
      const userBetween = llmMod.UserMessage.create({
        content: [llmMod.TextBlock.create({ text: "interruption" })],
      });
      const interiorOrphanResult = llmMod.ToolResultMessage.create({
        toolCallId: orphanId,
        toolName: "run_code",
        content: [llmMod.TextBlock.create({ text: "orphan-output" })],
      });
      const tailUser = llmMod.UserMessage.create({
        content: [llmMod.TextBlock.create({ text: "tail-user" })],
      });

      context.commit([validAssistant, validResult, userBetween, interiorOrphanResult, tailUser]);

      const slice = await compaction.compact(4, { reason: "overflow" });
      expect(slice).toBeDefined();
      expect(capturedBody).toHaveLength(4);
      expect(capturedBody[0] instanceof llmMod.AssistantMessage).toBe(true);
      const assistantCalls = (capturedBody[0] as llmMod.AssistantMessage).content.filter(
        (b): b is llmMod.ToolCallBlock => b instanceof llmMod.ToolCallBlock,
      );
      expect(assistantCalls.map((b) => b.id)).toEqual([validId]);
      expect(capturedBody[1] instanceof llmMod.ToolResultMessage).toBe(true);
      expect((capturedBody[1] as llmMod.ToolResultMessage).toolCallId).toBe(validId);
      expect(llmMod.extractText((capturedBody[2] as llmMod.UserMessage).content)).toBe(
        "interruption",
      );
      expect(llmMod.extractText((capturedBody[3] as llmMod.UserMessage).content)).toBe("tail-user");
    } finally {
      scope.dispose();
      modelScope.dispose();
    }
  });
});

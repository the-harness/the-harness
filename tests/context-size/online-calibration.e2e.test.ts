import { brand } from "@harness/brand";
import type { ModelId, ModelProviderId } from "@harness/model";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("calibrates per-model weights online via AgentLoop, guards hidden thinking, skips multimodal, and persists across SQLite reopen", async () => {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  const directory = mkdtempSync(join(artifacts, "online-calibration-"));
  const dbPath = join(directory, "history.sqlite");
  const harness = await createHarnessModules();

  try {
    const [
      { AgentLoop },
      { Context },
      { ContextSizeService },
      { useContextSize },
      { createDescriptor, Scope },
      { LinkedTree },
      { ImageBlock, InputTokensField, LlmUsage, OutputTokensField, TextBlock, UserMessage },
      { ScriptedMockLlmProvider },
      { ModelProvider, ModelProviderManager },
      { ModelSelectionService },
      { SqliteService },
      { TokenEstimatorService },
    ] = await Promise.all([
      harness.load<typeof import("../../packages/agent-loop/src/index.ts")>(
        "/packages/agent-loop/src/index.ts",
      ),
      harness.load<typeof import("../../packages/context/src/index.ts")>(
        "/packages/context/src/index.ts",
      ),
      harness.load<typeof import("../../packages/context-size/src/index.ts")>(
        "/packages/context-size/src/index.ts",
      ),
      harness.load<typeof import("../../packages/context-size/src/setups.ts")>(
        "/packages/context-size/src/setups.ts",
      ),
      harness.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      harness.load<typeof import("../../packages/linked-tree/src/index.ts")>(
        "/packages/linked-tree/src/index.ts",
      ),
      harness.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      harness.load<typeof import("../../packages/mock-llm/src/index.ts")>(
        "/packages/mock-llm/src/index.ts",
      ),
      harness.load<typeof import("../../packages/model-provider/src/index.ts")>(
        "/packages/model-provider/src/index.ts",
      ),
      harness.load<typeof import("../../packages/model-selection/src/index.ts")>(
        "/packages/model-selection/src/index.ts",
      ),
      harness.load<typeof import("../../packages/sqlite/src/index.ts")>(
        "/packages/sqlite/src/index.ts",
      ),
      harness.load<typeof import("../../packages/token-estimator/src/index.ts")>(
        "/packages/token-estimator/src/index.ts",
      ),
    ]);

    const openRuntime = async (
      providerId: ModelProviderId,
      modelId: ModelId,
      withSharedEstimator = true,
    ) => {
      const root = Scope.createRoot();
      root.provideAll([
        LinkedTree,
        ModelProviderManager,
        createDescriptor(SqliteService, { path: dbPath }),
        ...(withSharedEstimator ? [TokenEstimatorService] : []),
      ]);
      const providerScope = root.get(ModelProviderManager).createProviderScope(providerId);
      providerScope.provide(
        ModelProvider,
        createDescriptor(ScriptedMockLlmProvider, {
          providerId,
          models: [{ id: modelId, name: modelId }],
        }),
      );
      const provider = providerScope.get(ModelProvider) as InstanceType<
        typeof ScriptedMockLlmProvider
      >;

      const agent = root.createChild({ id: `session-${providerId}` });
      agent.provideAll([
        AgentLoop,
        Context,
        ContextSizeService,
        ModelSelectionService,
      ]);
      agent.get(ModelSelectionService).select(modelId);
      agent.setup(useContextSize);
      await root.ready();
      await agent.ready();

      const db = root.get(SqliteService);
      return {
        root,
        agent,
        provider,
        db,
        async close() {
          try {
            root.dispose();
          } finally {
            await db.close();
          }
        },
      };
    };

    // Probe messages for verifying calibrated estimates
    const cjkProbe = UserMessage.create({
      content: [TextBlock.create({ text: "\u6d4b\u8bd5\u4e2d\u6587\u5206\u8bcd\u5bc6\u5ea6\u6821\u51c6".repeat(40) })], // 400 CJK chars
    });
    const digitProbe = UserMessage.create({
      content: [TextBlock.create({ text: "0123456789".repeat(40) })], // 400 ASCII digits
    });

    // 1. Online convergence on dense CJK + digit-heavy turns via AgentLoop + useContextSize
    // True tokenizer for "dense-mock": CJK = 1.6 tok/char, digits = 0.95 tok/char, alpha = 0.23, struct = 4
    let calibratedCjkEstimate = 0;
    let calibratedDigitEstimate = 0;
    const denseModelId = brand<ModelId>("dense-mock/mock");
    const hiddenModelId = brand<ModelId>("hidden-think/mock");

    {
      const rt = await openRuntime(brand<ModelProviderId>("dense-mock"), denseModelId);
      try {
        const size = rt.agent.get(ContextSizeService);
        const context = rt.agent.get(Context);
        const loop = rt.agent.get(AgentLoop);

        const priorCjk = size.sizeOf(cjkProbe);
        const priorDigit = size.sizeOf(digitProbe);
        // Prior predicts ~400*0.90 + 4 = 364 for CJK, ~400*0.45 + 4 = 184 for digits
        expect(priorCjk).toBeLessThan(400);
        expect(priorDigit).toBeLessThan(210);

        let runningInput = 200; // base overhead
        for (let step = 0; step < 8; step += 1) {
          const isCjk = step % 2 === 0;
          const userText = isCjk ? "\u6c49\u8bed\u53e5\u5b50\u7528\u4e8e\u5728\u7ebf\u6743\u91cd\u6821\u51c6".repeat(25) : "9876543210".repeat(30);
          const replyText = isCjk ? "\u6a21\u578b\u56de\u590d\u4e2d\u6587\u5185\u5bb9\u7528\u4e8e\u6d4b\u8bd5".repeat(20) : "1234567890".repeat(20);
          const userTrueTokens = isCjk ? Math.round(userText.length * 1.6) + 4 : Math.round(userText.length * 0.95) + 4;
          const replyTrueTokens = isCjk ? Math.round(replyText.length * 1.6) + 4 : Math.round(replyText.length * 0.95) + 4;

          runningInput += userTrueTokens;
          rt.provider.enqueue({
            text: replyText,
            usage: new LlmUsage()
              .set(InputTokensField, runningInput)
              .set(OutputTokensField, replyTrueTokens),
          });
          context.pending.push(UserMessage.create({ content: [TextBlock.create({ text: userText })] }));
          await loop.run();
          runningInput += replyTrueTokens;
        }

        calibratedCjkEstimate = size.sizeOf(cjkProbe);
        calibratedDigitEstimate = size.sizeOf(digitProbe);

        // True CJK probe = 400 * 1.6 + 4 = 644; true digit probe = 400 * 0.95 + 4 = 384
        // Calibrated estimates must move strongly toward truth (within 20%)
        expect(calibratedCjkEstimate).toBeGreaterThan(520);
        expect(calibratedCjkEstimate).toBeLessThan(760);
        expect(calibratedDigitEstimate).toBeGreaterThan(300);
        expect(calibratedDigitEstimate).toBeLessThan(470);

        // 3. Multimodal turn must be skipped from updating text weights, and TokenEstimatorService
        //    directly estimates both image + text ContentBlocks and skips ImageBlock in observe()
        const estimator = rt.root.get(TokenEstimatorService);
        const sampleImage = ImageBlock.create({ mimeType: "image/png", width: 1024, height: 1024 });
        const sampleText = TextBlock.create({ text: "\u770b\u8fd9\u5f20\u56fe" });
        const imageOnlyTokens = estimator.estimate([sampleImage], denseModelId);
        const textOnlyTokens = estimator.estimate([sampleText], denseModelId);
        expect(imageOnlyTokens).toBeGreaterThan(500);
        expect(textOnlyTokens).toBeGreaterThan(0);
        expect(estimator.estimate([sampleImage, sampleText], denseModelId)).toBe(
          imageOnlyTokens + textOnlyTokens,
        );

        const beforeMultimodalCjk = size.sizeOf(cjkProbe);
        const beforeMultimodalDigit = size.sizeOf(digitProbe);
        estimator.observe({
          modelId: denseModelId,
          delta: { content: [sampleImage, TextBlock.create({ text: "\u6d4b\u8bd5\u4e2d\u6587".repeat(50) })], tokens: 80_000 },
          output: { content: [sampleImage, TextBlock.create({ text: "0123456789".repeat(30) })], tokens: 60_000 },
        });
        expect(size.sizeOf(cjkProbe)).toBe(beforeMultimodalCjk);
        expect(size.sizeOf(digitProbe)).toBe(beforeMultimodalDigit);

        rt.provider.enqueue({
          text: "ok",
          usage: new LlmUsage()
            .set(InputTokensField, runningInput + 50_000) // huge multimodal spike
            .set(OutputTokensField, 5),
        });
        context.pending.push(
          UserMessage.create({
            content: [sampleText, sampleImage],
          }),
        );
        await loop.run();

        expect(size.sizeOf(cjkProbe)).toBe(beforeMultimodalCjk);
        expect(size.sizeOf(digitProbe)).toBe(beforeMultimodalDigit);

        await rt.db.flush();
      } finally {
        await rt.close();
      }
    }

    // 2. B+guardedA rejects inflated hidden-thinking Channel A turns without polluting input estimates
    {
      const rt = await openRuntime(brand<ModelProviderId>("hidden-think"), hiddenModelId);
      try {
        const size = rt.agent.get(ContextSizeService);
        const context = rt.agent.get(Context);
        const loop = rt.agent.get(AgentLoop);

        const alphaProbe = UserMessage.create({
          content: [TextBlock.create({ text: "hello world programming code ".repeat(30) })],
        });
        const priorAlpha = size.sizeOf(alphaProbe);

        // Turn 1 (countB === 0): visible reply is ~100 prior tokens, but outputTokens is 450 (4.5x hidden thinking)
        // Guard must reject ratioA > 1.6 when countB === 0.
        const reply1 = "The answer is straightforward and concise. ".repeat(10);
        rt.provider.enqueue({
          text: reply1,
          usage: new LlmUsage()
            .set(InputTokensField, 120)
            .set(OutputTokensField, 450),
        });
        context.pending.push(
          UserMessage.create({
            content: [TextBlock.create({ text: "Explain this briefly. ".repeat(20) })],
          }),
        );
        await loop.run();

        // Weights must remain completely unpolluted (identical to prior)
        expect(size.sizeOf(alphaProbe)).toBe(priorAlpha);

        // Turn 2: Channel B observes normal 1.0x input delta, while Channel A again has 3.5x hidden thinking
        const user2 = "Here is another normal English prompt for testing input delta calibration. ".repeat(10);
        const reply2 = "Short visible answer with hidden chain of thought. ".repeat(10);
        const expectedDelta = size.sizeOf(
          UserMessage.create({ content: [TextBlock.create({ text: reply1 + user2 })] }),
        );
        rt.provider.enqueue({
          text: reply2,
          usage: new LlmUsage()
            .set(InputTokensField, 120 + expectedDelta)
            .set(OutputTokensField, 500), // 3.5x+ inflated hidden thinking
        });
        context.pending.push(UserMessage.create({ content: [TextBlock.create({ text: user2 })] }));
        await loop.run();

        // Still unpolluted: within 15% of priorAlpha (would be >2.5x if Channel A leaked)
        const afterGuardAlpha = size.sizeOf(alphaProbe);
        expect(afterGuardAlpha).toBeLessThan(Math.round(priorAlpha * 1.15));
        expect(afterGuardAlpha).toBeGreaterThan(Math.round(priorAlpha * 0.85));

        await rt.db.flush();
      } finally {
        await rt.close();
      }
    }

    // 4. SQLite persistence across Scope close & reopen via TokenEstimatorService
    {
      const reopened = await openRuntime(brand<ModelProviderId>("dense-mock"), denseModelId);
      try {
        const size = reopened.agent.get(ContextSizeService);
        expect(size.sizeOf(cjkProbe)).toBe(calibratedCjkEstimate);
        expect(size.sizeOf(digitProbe)).toBe(calibratedDigitEstimate);
      } finally {
        await reopened.close();
      }
    }

    // 5. ContextSizeService works standalone without TokenEstimatorService provided (prior fallback)
    {
      const localModelId = brand<ModelId>("local-fallback/mock");
      const standalone = await openRuntime(
        brand<ModelProviderId>("local-fallback"),
        localModelId,
        false,
      );
      try {
        const size = standalone.agent.get(ContextSizeService);
        const context = standalone.agent.get(Context);
        const loop = standalone.agent.get(AgentLoop);

        // Falls back cleanly to prior weights and does not load persisted dense-mock weights
        const modelSelection = standalone.agent.get(ModelSelectionService);
        const priorCjk = size.sizeOf(cjkProbe);
        expect(priorCjk).toBeLessThan(400);
        modelSelection.select(denseModelId);
        expect(size.contextSize([cjkProbe])).toBe(priorCjk);
        modelSelection.select(localModelId);

        standalone.provider.enqueue({
          text: "\u6a21\u578b\u56de\u590d\u4e2d\u6587\u5185\u5bb9",
          usage: new LlmUsage().set(InputTokensField, 120).set(OutputTokensField, 30),
        });
        context.pending.push(
          UserMessage.create({ content: [TextBlock.create({ text: "\u6c49\u8bed\u53e5\u5b50\u7528\u4e8e\u56de\u9000\u9a8c\u8bc1" })] }),
        );
        await loop.run();

        expect(size.sizeOf(cjkProbe)).toBe(priorCjk);
        const history = [];
        for await (const { message } of context.readBackward()) history.push(message);
        history.reverse();
        const est = size.contextSize(history);
        expect(est).toBe(150);
      } finally {
        await standalone.close();
      }
    }
  } finally {
    await harness.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

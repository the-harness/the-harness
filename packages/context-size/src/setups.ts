import { AgentLoop, AgentLoopUsageSource } from "@harness/agent-loop";
import { brand } from "@harness/brand";
import { defineSetup, inject, optionalInject } from "@harness/di";
import {
  CacheReadTokensField,
  CacheWriteTokensField,
  ContentMessage,
  InputTokensField,
  OutputTokensField,
  type LlmUsage,
  type Message,
} from "@harness/llm";
import { ModelSelectionService } from "@harness/model-selection";
import type { ModelId, ModelProviderId } from "@harness/model";
import { TokenEstimatorService, type TokenSample } from "@harness/token-estimator";
import { MeasuredContextField, MeasuredOutputField } from "./index.ts";

interface PreviousStep {
  readonly modelId: ModelId;
  readonly messages: readonly Message[];
  readonly inputTotal: number;
}

function extractDelta(
  prev: PreviousStep | undefined,
  modelId: ModelId,
  curr: readonly Message[],
  inputTotal: number,
): TokenSample | undefined {
  if (
    prev === undefined ||
    prev.modelId !== modelId ||
    inputTotal <= prev.inputTotal ||
    curr.length <= prev.messages.length
  ) {
    return undefined;
  }
  for (let i = 0; i < prev.messages.length; i += 1) {
    if (prev.messages[i]!.id !== curr[i]!.id) return undefined;
  }
  const content = curr
    .slice(prev.messages.length)
    .flatMap((m) => (m instanceof ContentMessage ? m.content : []));
  return content.length > 0 ? { content, tokens: inputTotal - prev.inputTotal } : undefined;
}

export const useContextSize = defineSetup(() => {
  const loop = inject(AgentLoop);
  const tokenEstimator = optionalInject(TokenEstimatorService);

  loop.hooks.handleOutput.use(({ response }, next) => {
    const usage = response.usage;
    if (usage !== undefined) {
      const outputTokens = usage.get(OutputTokensField);
      if (outputTokens !== undefined) {
        response.message.meta.set(MeasuredOutputField, outputTokens);
      }
      const inputTotal = inputTokensOf(usage);
      if (response.error === undefined && inputTotal > 0) {
        response.message.meta.set(MeasuredContextField, {
          tokens: inputTotal + (outputTokens ?? 0),
          provider: brand<ModelProviderId>(response.message.provider),
          model: brand<ModelId>(response.message.model),
        });
      }
    }
    return next();
  });

  if (tokenEstimator === undefined) return;
  // Only main-loop requests extend one another, so consecutive ones calibrate the estimator.
  let previousStep: PreviousStep | undefined;
  inject(ModelSelectionService).hooks.stream.use((request, next) => {
    const stream = next(request);
    if (!(request.usageSource instanceof AgentLoopUsageSource)) return stream;
    void stream.result().then(
      (response) => {
        const usage = response.usage;
        if (usage === undefined || response.error !== undefined) return;
        const modelId = brand<ModelId>(response.message.model);
        const inputTotal = inputTokensOf(usage);
        const outputTokens = usage.get(OutputTokensField);
        const delta = extractDelta(previousStep, modelId, request.messages, inputTotal);
        const output =
          outputTokens !== undefined && outputTokens > 0 && response.message.content.length > 0
            ? { content: response.message.content, tokens: outputTokens }
            : undefined;
        tokenEstimator.observe({ modelId, delta, output });
        if (inputTotal > 0) previousStep = { modelId, messages: request.messages, inputTotal };
      },
      () => {},
    );
    return stream;
  });
});

function inputTokensOf(usage: LlmUsage): number {
  return (
    (usage.get(InputTokensField) ?? 0) +
    (usage.get(CacheReadTokensField) ?? 0) +
    (usage.get(CacheWriteTokensField) ?? 0)
  );
}

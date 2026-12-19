import { AgentLoop } from "@harness/agent-loop";
import { brand } from "@harness/brand";
import { defineSetup, inject, optionalInject } from "@harness/di";
import {
  CacheReadTokensField,
  CacheWriteTokensField,
  ContentMessage,
  InputTokensField,
  OutputTokensField,
  type Message,
} from "@harness/llm";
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

  let currentSentMessages: readonly Message[] | undefined;
  let previousStep: PreviousStep | undefined;

  loop.hooks.prepareMessages.use(async (history, next) => {
    const messages = await next(history);
    currentSentMessages = messages;
    return messages;
  });

  loop.hooks.handleOutput.use(({ response }, next) => {
    const sentMessages = currentSentMessages;
    currentSentMessages = undefined;
    const usage = response.usage;
    if (usage !== undefined) {
      const outputTokens = usage.get(OutputTokensField);
      if (outputTokens !== undefined) {
        response.message.meta.set(MeasuredOutputField, outputTokens);
      }
      const inputTotal =
        (usage.get(InputTokensField) ?? 0) +
        (usage.get(CacheReadTokensField) ?? 0) +
        (usage.get(CacheWriteTokensField) ?? 0);
      const modelId = brand<ModelId>(response.message.model);
      const providerId = brand<ModelProviderId>(response.message.provider);
      if (response.error === undefined && inputTotal > 0) {
        response.message.meta.set(MeasuredContextField, {
          tokens: inputTotal + (outputTokens ?? 0),
          provider: providerId,
          model: modelId,
        });
      }
      if (tokenEstimator !== undefined && sentMessages !== undefined && response.error === undefined) {
        const delta = extractDelta(previousStep, modelId, sentMessages, inputTotal);
        const output =
          outputTokens !== undefined &&
          outputTokens > 0 &&
          response.message.content.length > 0
            ? { content: response.message.content, tokens: outputTokens }
            : undefined;
        tokenEstimator.observe({ modelId, delta, output });
      }
      if (response.error === undefined && inputTotal > 0 && sentMessages !== undefined) {
        previousStep = { modelId, messages: sentMessages, inputTotal };
      }
    }
    return next();
  });
});

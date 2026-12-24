import { brand } from "@harness/brand";
import { brandedSchema } from "@harness/brand/zod";
import { optionalInject } from "@harness/di";
import {
  AssistantMessage,
  ContentMessage,
  IncompleteField,
  MessageMeta,
  SystemMessage,
  TextBlock,
  snapshotSystemPrompt,
  type Message,
  type ToolDeclaration,
} from "@harness/llm";
import { AddToolMessage, RemoveToolMessage } from "@harness/llm-tool-update";
import type { ModelId, ModelProviderId } from "@harness/model";
import { ModelSelectionService } from "@harness/model-selection";
import { TokenEstimatorService } from "@harness/token-estimator";
import { ToolCallService } from "@harness/tool-call";
import { z } from "zod";

const MESSAGE_FRAMING_TOKENS = 4;

const toolContentCache = new WeakMap<ToolDeclaration, readonly [TextBlock]>();

function getCachedToolContent(tool: ToolDeclaration): readonly [TextBlock] {
  let cached = toolContentCache.get(tool);
  if (cached === undefined) {
    cached = [TextBlock.create({ text: JSON.stringify(tool) })];
    toolContentCache.set(tool, cached);
  }
  return cached;
}

export const MeasuredOutputField = MessageMeta.defineField(
  "core:context-size:measured-output",
  z.number(),
);

export const MeasuredContextField = MessageMeta.defineField(
  "core:context-size:measured-context",
  z.object({
    tokens: z.number(),
    provider: brandedSchema<ModelProviderId>(z.string()),
    model: brandedSchema<ModelId>(z.string()),
  }),
);

export class ContextSizeService {
  private readonly tokenEstimator =
    optionalInject(TokenEstimatorService) ?? new TokenEstimatorService({ persist: false });
  private readonly modelSelection = optionalInject(ModelSelectionService);
  private readonly toolCall = optionalInject(ToolCallService);

  private currentModelId(): ModelId | undefined {
    return this.modelSelection?.model?.id ?? this.modelSelection?.current ?? undefined;
  }

  protected estimateMessage(message: Message, modelId?: ModelId): number {
    if (!(message instanceof ContentMessage)) {
      return 0;
    }
    return (
      this.tokenEstimator.estimate(message.content, modelId ?? brand<ModelId>("")) +
      MESSAGE_FRAMING_TOKENS
    );
  }

  private sizeOfMessage(message: Message, modelId?: ModelId): number {
    const measured = message.meta.get(MeasuredOutputField);
    if (measured !== undefined) {
      return measured;
    }
    return this.estimateMessage(message, modelId);
  }

  sizeOf(message: Message): number {
    return this.sizeOfMessage(message, this.currentModelId());
  }

  sizeOfTool(tool: ToolDeclaration): number {
    return this.tokenEstimator.estimate(
      getCachedToolContent(tool),
      this.currentModelId() ?? brand<ModelId>(""),
    );
  }

  contextSize(messages: readonly Message[]): number {
    const selectedModel = this.modelSelection?.model;
    const modelId = selectedModel?.id ?? this.modelSelection?.current ?? undefined;
    const provider = selectedModel?.provider;

    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const msg = messages[i]!;
      if (!(msg instanceof AssistantMessage)) continue;
      if (msg.meta.get(IncompleteField) !== undefined) continue;
      const anchor = msg.meta.get(MeasuredContextField);
      if (anchor === undefined || anchor.tokens <= 0) continue;
      if (provider !== undefined && anchor.provider !== provider) continue;
      if (modelId !== undefined && anchor.model !== modelId) continue;

      const anchorModelId = modelId ?? anchor.model;
      let estimated = 0;
      for (let j = i + 1; j < messages.length; j += 1) {
        estimated += this.sizeOfMessage(messages[j]!, anchorModelId);
      }
      return anchor.tokens + estimated;
    }

    const systemMessages: SystemMessage[] = [];
    const activeTools = new Map<string, ToolDeclaration>();
    let estimated = 0;

    for (const msg of messages) {
      if (msg instanceof SystemMessage) {
        systemMessages.push(msg);
      } else if (msg instanceof AddToolMessage) {
        activeTools.set(msg.tool.name, msg.tool);
      } else if (msg instanceof RemoveToolMessage) {
        activeTools.delete(msg.toolName);
      } else {
        estimated += this.sizeOfMessage(msg, modelId);
      }
    }

    for (const sys of snapshotSystemPrompt(systemMessages)) {
      estimated += this.sizeOfMessage(sys, modelId);
    }
    if (this.toolCall !== undefined) {
      for (const tool of this.toolCall.tools) {
        const decl = tool.declaration();
        activeTools.set(decl.name, decl);
      }
    }
    for (const tool of activeTools.values()) {
      estimated += this.tokenEstimator.estimate(
        getCachedToolContent(tool),
        modelId ?? brand<ModelId>(""),
      );
    }

    return estimated;
  }
}

import { isInFlightDraft } from "@harness/agent-loop";
import type { Context } from "@harness/context";
import {
  AssistantMessage,
  TextBlock,
  ToolCallBlock,
  ToolResultMessage,
  UserMessage,
  type Message,
  type ToolCallId,
} from "@harness/llm";
import type { ModelInput } from "@harness/model-input";

function findCompletedPendingResults(pending: readonly Message[]): Map<ToolCallId, ToolResultMessage> {
  const map = new Map<ToolCallId, ToolResultMessage>();
  for (const msg of pending) {
    if (msg instanceof ToolResultMessage && !msg.pending) {
      map.set(msg.toolCallId, msg);
    }
  }
  return map;
}

export function buildClosingToolResults(
  lastAssistant: AssistantMessage,
  pending: readonly Message[],
  placeholderFactory: (block: ToolCallBlock) => string,
): ToolResultMessage[] {
  const completed = findCompletedPendingResults(pending);
  const results: ToolResultMessage[] = [];
  for (const block of lastAssistant.content) {
    if (!(block instanceof ToolCallBlock)) continue;
    const existing = completed.get(block.id);
    if (existing) {
      results.push(
        ToolResultMessage.create({
          toolCallId: existing.toolCallId,
          toolName: existing.toolName,
          isError: existing.isError,
          triggersStep: false,
          content: [...existing.content],
        }),
      );
    } else {
      results.push(
        ToolResultMessage.create({
          toolCallId: block.id,
          toolName: block.name,
          triggersStep: false,
          content: [TextBlock.create({ text: placeholderFactory(block) })],
        }),
      );
    }
  }
  return results;
}

export async function forkContextLosslessly(
  sourceContext: Context,
  targetContextId: string,
  spawnedName: string,
): Promise<readonly Message[]> {
  const at = sourceContext.length;
  await sourceContext.clone(at, targetContextId);

  const appended: Message[] = [];
  const placeholder = (block: ToolCallBlock) =>
    `[Forked here: session '${spawnedName}' was forked from parent during '${block.name}' (${block.id})]`;

  const draft = sourceContext.pending.find(
    (m): m is AssistantMessage => m instanceof AssistantMessage && isInFlightDraft(m),
  );
  if (draft) {
    // Strip InFlightDraftField by creating a clean committed AssistantMessage copy.
    const cleanAssistant = AssistantMessage.create({
      provider: draft.provider,
      model: draft.model,
      content: [...draft.content],
    });
    appended.push(cleanAssistant);
    appended.push(...buildClosingToolResults(cleanAssistant, sourceContext.pending, placeholder));
    return appended;
  }

  const head = sourceContext.head;
  if (head instanceof AssistantMessage) {
    appended.push(...buildClosingToolResults(head, sourceContext.pending, placeholder));
  }
  return appended;
}

// Built like a step without committing; queued input is left for the real step.
export async function buildBtwMessages(options: {
  readonly input: ModelInput;
  readonly context: Context;
  readonly question: string;
  readonly signal: AbortSignal;
}): Promise<Message[]> {
  const request = await options.input.build(options.signal, { commit: false });
  const queued = new Set(
    options.context.pending.filter((m) => m instanceof UserMessage && m.triggersStep),
  );
  return [
    ...request.filter((m) => !queued.has(m)),
    UserMessage.create({
      triggersStep: true,
      content: [
        TextBlock.create({
          text: `[Side Question (btw) — answer concisely based on your current context. Do NOT call any tools.]\n\n${options.question}`,
        }),
      ],
    }),
  ];
}

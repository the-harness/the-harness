import { ContextState, type Context } from "@harness/context";
import {
  AbortedErrorInfo,
  AssistantMessage,
  IncompleteField,
  type ContentBlock,
  type LlmChunk,
  LlmError,
  type LlmErrorInfo,
  type LlmResponse,
  type LlmStream,
  MaxTokensErrorInfo,
  MessageMeta,
  mergeStreamChunk,
  StreamFinishChunk,
  TextBlock,
  ToolCallBlock,
  type Message,
} from "@harness/llm";
import { z } from "zod";

// Marks the provisional assistant reply held in pending while a step streams.
export const InFlightDraftField = MessageMeta.defineField("core:agent-loop:draft", z.boolean());

export function isInFlightDraft(message: Message): boolean {
  return message.meta.get(InFlightDraftField) === true;
}

const InFlightCommitField = ContextState.defineField(
  "core:agent-loop:in-flight",
  z.object({
    startIndex: z.number(),
    // Committed head when the step began; the rollback only applies while it is still there.
    baseId: z.string().nullable(),
    finalized: z.boolean(),
    contextId: z.string().optional(),
  }),
);

// An unfinished tool call has no result to pair with, and a blank text block would be sent as is.
function isStreamedContent(block: ContentBlock): boolean {
  if (block instanceof ToolCallBlock) return false;
  return !(block instanceof TextBlock && block.text.trim() === "");
}

function incomplete(
  draft: AssistantMessage,
  error: LlmErrorInfo,
  content: readonly ContentBlock[],
): AssistantMessage {
  draft.meta.set(IncompleteField, error);
  return AssistantMessage.create({
    id: draft.id,
    provider: draft.provider,
    model: draft.model,
    content,
    meta: draft.meta,
  });
}

function draftOf(context: Context): AssistantMessage | undefined {
  return context.pending.find(
    (message): message is AssistantMessage =>
      message instanceof AssistantMessage && isInFlightDraft(message),
  );
}

// Commits the pending in-flight draft, if any, ahead of explicit messages.
export function commitInFlightDraft(
  context: Context,
  messages: readonly Message[] = [],
): readonly Message[] {
  const draft = draftOf(context);
  if (draft !== undefined) draft.meta.delete(InFlightDraftField);
  return context.commit(draft === undefined ? messages : [draft, ...messages]);
}

// A user abort keeps a draft that already streamed text; unsigned thinking alone would be dropped
// on replay. Any other unfinished step rolls back and its input returns to pending.
async function settle(context: Context, error: LlmErrorInfo): Promise<void> {
  const info = context.state.get(InFlightCommitField);
  if (!info) return;
  try {
    // A cloned context inherits the parent's committed marker; never uncommit its history.
    if (info.contextId !== undefined && info.contextId !== context.id) return;
    const draft = draftOf(context);
    if (draft !== undefined) {
      if (info.finalized) {
        // A reply already finalized for handleOutput stays in history even if that step fails.
        commitInFlightDraft(context);
        return;
      }
      const content = draft.content.filter(isStreamedContent);
      if (error instanceof AbortedErrorInfo && content.some((block) => block instanceof TextBlock)) {
        draft.meta.delete(InFlightDraftField);
        context.commit([incomplete(draft, error, content)]);
        return;
      }
      const index = context.pending.findIndex(isInFlightDraft);
      if (index !== -1) context.pending.splice(index, 1);
    }
    if (await isBaseIntact(context, info.startIndex, info.baseId)) await context.uncommit(info.startIndex);
  } finally {
    context.state.delete(InFlightCommitField);
  }
}

async function isBaseIntact(context: Context, startIndex: number, baseId: string | null): Promise<boolean> {
  if (context.length < startIndex) return false;
  if (startIndex === 0) return baseId === null;
  for await (const entry of context.readBackward({ before: startIndex })) return entry.message.id === baseId;
  return false;
}

// Owns the Context side of one step: committed input, pending draft, and recovery.
export class InFlightStep {
  static recover(context: Context): Promise<void> {
    return settle(context, AbortedErrorInfo.create({ message: "The run was interrupted." }));
  }

  private response: LlmResponse | undefined;

  constructor(private readonly context: Context, private readonly signal: AbortSignal) {
  }

  // Persisted before ModelInput commits the input, so a crash after that commit still rolls it back.
  begin(): void {
    this.signal.throwIfAborted();
    this.context.state.set(InFlightCommitField, {
      startIndex: this.context.length,
      baseId: this.context.head?.id ?? null,
      finalized: false,
      contextId: this.context.id,
    });
  }

  merge(chunk: LlmChunk): void {
    this.signal.throwIfAborted();
    if (chunk instanceof StreamFinishChunk) this.response = chunk.response;
    const draft = draftOf(this.context);
    const next = mergeStreamChunk(draft, chunk);
    if (!next || next === draft) return;
    this.setDraft(next);
  }

  async finalize(stream: LlmStream): Promise<LlmResponse> {
    const response = this.response ?? (await stream.result());
    this.signal.throwIfAborted();
    if (response.error !== undefined && !(response.error instanceof MaxTokensErrorInfo)) {
      throw new LlmError(response.error);
    }
    if (response.error) response.message.meta.set(IncompleteField, response.error);
    this.setDraft(response.message);
    const info = this.context.state.get(InFlightCommitField);
    if (info !== undefined) {
      this.context.state.set(InFlightCommitField, { ...info, finalized: true });
    }
    return response;
  }

  commit(): void {
    commitInFlightDraft(this.context);
    this.context.state.delete(InFlightCommitField);
  }

  abandon(error: LlmErrorInfo): Promise<void> {
    return settle(this.context, error);
  }

  private setDraft(next: AssistantMessage): void {
    next.meta.set(InFlightDraftField, true);
    const pending = this.context.pending;
    const index = pending.findIndex(isInFlightDraft);
    if (index === -1) pending.push(next);
    else pending[index] = next;
  }
}

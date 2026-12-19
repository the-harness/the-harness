import { setTimeout as delay } from "node:timers/promises";
import {
  isRetryableAssistantError,
  parseStreamingJson,
  retryDelayMs,
  type RetryPolicy,
} from "@earendil-works/pi-ai";
import type {
  AgentSessionEvent,
  AgentSessionEventListener,
  ExtensionRunner,
} from "@earendil-works/pi-coding-agent";
import {
  StreamFinishChunk,
  TextDeltaChunk,
  ThinkingDeltaChunk,
  ToolCallDeltaChunk,
  ToolCallEndChunk,
  ToolCallStartChunk,
  type LlmChunk,
  type LlmResponse,
  type ToolResultMessage,
} from "@harness/llm";
import {
  fromPiAssistant,
  parseToolInput,
  piUsage,
  replacePiToolResult,
  stampResponse,
  toPiMessages,
  type PiAssistant,
  type PiMessage,
} from "./extension-content.ts";

type AssistantUpdate = Extract<
  AgentSessionEvent,
  { type: "message_update" }
>["assistantMessageEvent"];
type ToolResult = Extract<PiMessage, { role: "toolResult" }>;
export type TurnInputMessage = Extract<PiMessage, { role: "system" | "user" | "custom" }>;

export interface PersistedTurn {
  readonly turnIndex: number;
  readonly message: PiAssistant;
  readonly toolResults: ToolResult[];
  readonly messageEntryId: string;
  readonly toolResultEntryIds: string[];
}

type BeforeTurnEnd = (turn: PersistedTurn) => Promise<void>;
type SummaryAttemptStart = Extract<
  AgentSessionEvent,
  { type: "summarization_retry_attempt_start" }
>;

export type RetrySummary = <T>(
  start: SummaryAttemptStart,
  signal: AbortSignal,
  summarize: () => Promise<T>,
) => Promise<T>;

export class PiEvents {
  private readonly listeners = new Set<AgentSessionEventListener>();
  private readonly backpressure = new Set<() => Promise<void>>();
  private readonly newMessages: PiMessage[] = [];
  private current?: PiAssistant;
  private messageEntryId?: string;
  private open?: { readonly kind: "thinking" | "text"; readonly index: number };
  private sourceIndex?: number;
  private readonly toolCalls = new Map<number, { readonly id: string; json: string }>();
  private finalized = false;
  private failedResponse?: LlmResponse;
  private assistantStarted = false;
  private turnIndex = 0;
  private extensionEvents = Promise.resolve();
  private pendingEvents = 0;

  private readonly project: (message: PiMessage, nativeId?: string) => string | undefined;
  private readonly getRunner: () => ExtensionRunner | undefined;

  constructor(
    project: (message: PiMessage, nativeId?: string) => string | undefined,
    getRunner: () => ExtensionRunner | undefined,
  ) {
    this.project = project;
    this.getRunner = getRunner;
  }

  subscribe(listener: AgentSessionEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  subscribeBackpressure(listener: () => Promise<void>): () => void {
    this.backpressure.add(listener);
    return () => this.backpressure.delete(listener);
  }

  async flush(): Promise<void> {
    await this.flushExtensionEvents();
    for (const listener of this.backpressure) await listener();
  }

  async flushExtensionEvents(): Promise<void> {
    while (this.pendingEvents > 0) await this.extensionEvents;
  }

  async retrySummarization<T>(
    start: SummaryAttemptStart,
    model: { id: string; provider: string; api: PiAssistant["api"] },
    policy: RetryPolicy,
    signal: AbortSignal,
    summarize: () => Promise<T>,
  ): Promise<T> {
    let attempt = 0;
    try {
      for (;;) {
        signal.throwIfAborted();
        try {
          return await summarize();
        } catch (error) {
          signal.throwIfAborted();
          if (!policy.enabled || attempt >= policy.maxRetries) throw error;
          const errorMessage = error instanceof Error ? error.message : String(error);
          if (
            !isRetryableAssistantError({
              role: "assistant",
              content: [],
              stopReason: "error",
              errorMessage,
              model: model.id,
              provider: model.provider,
              api: model.api,
              timestamp: Date.now(),
              usage: piUsage(),
            })
          )
            throw error;

          const delayMs = retryDelayMs(policy, ++attempt);
          this.emit({
            type: "summarization_retry_scheduled",
            attempt,
            maxAttempts: policy.maxRetries,
            delayMs,
            errorMessage,
          });
          await delay(delayMs, undefined, { signal });
          this.emit(start);
        }
      }
    } finally {
      if (attempt > 0) this.emit({ type: "summarization_retry_finished" });
    }
  }

  emit(event: AgentSessionEvent, extensionHandled = false): void {
    const snapshot = event.type === "message_update" || (event.type === "message_start" && event.message.role === "assistant")
      ? structuredClone(event)
      : event;
    const notify = (value = snapshot) => {
      for (const listener of this.listeners) listener(value);
    };
    if (event.type === "message_end") this.newMessages.push(event.message);
    const runner = this.getRunner();
    if (runner && !extensionHandled) {
      if (event.type === "message_end" && runner.hasHandlers("message_end")) {
        this.enqueueEvent(async () => {
          await runner.emitMessageEnd(event);
          notify();
        });
        return;
      }
      const isToolEvent =
        event.type === "tool_execution_start" ||
        event.type === "tool_execution_update" ||
        event.type === "tool_execution_end";
      if (
        (event.type === "message_start" ||
          event.type === "message_update" ||
          (isToolEvent && event.parentToolCallId === undefined)) &&
        runner.hasHandlers(event.type)
      ) {
        this.enqueueEvent(async () => {
          await runner.emit(snapshot);
          notify(snapshot);
        });
        return;
      }
    }
    if (this.pendingEvents > 0) this.enqueueEvent(() => notify());
    else notify();
  }

  private enqueueEvent(callback: () => void | Promise<void>): void {
    this.pendingEvents++;
    this.extensionEvents = this.extensionEvents.then(callback).finally(() => this.pendingEvents--);
  }

  async start(): Promise<void> {
    this.newMessages.length = 0;
    this.turnIndex = 0;
    await this.getRunner()?.emit({ type: "agent_start" });
    this.emit({ type: "agent_start" });
  }

  async prepareTurn(): Promise<void> {
    await this.flushExtensionEvents();
    await this.getRunner()?.emit({
      type: "turn_start",
      turnIndex: this.turnIndex++,
      timestamp: Date.now(),
    });
  }

  startTurn(model: { id: string; provider: string; api: PiAssistant["api"] }): void {
    this.current = {
      role: "assistant",
      content: [],
      api: model.api,
      provider: model.provider,
      model: model.id,
      stopReason: "pending",
      timestamp: Date.now(),
      usage: piUsage(),
    };
    this.open = undefined;
    this.sourceIndex = undefined;
    this.toolCalls.clear();
    this.messageEntryId = undefined;
    this.finalized = false;
    this.failedResponse = undefined;
    this.assistantStarted = false;
    this.emit({ type: "turn_start" });
  }

  setRequestModel(model: { id: string; provider: string; api: PiAssistant["api"] }): void {
    if (this.current) {
      this.current = { ...this.current, model: model.id, provider: model.provider, api: model.api };
      this.startAssistant(this.current);
    }
  }

  async editTurnInput(message: TurnInputMessage): Promise<TurnInputMessage> {
    const runner = this.getRunner();
    if (!runner) return message;
    await this.flushExtensionEvents();
    if (runner.hasHandlers("message_start")) {
      await runner.emit({ type: "message_start", message: structuredClone(message) });
    }
    if (!runner.hasHandlers("message_end")) return message;
    const replacement = await runner.emitMessageEnd({ type: "message_end", message });
    if (replacement?.role !== message.role) return message;
    if (replacement?.role === "system") return replacement;
    if (replacement?.role === "user" || replacement?.role === "custom") {
      return { ...replacement, content: replacement.content ?? [] };
    }
    return message;
  }

  publishTurnInput(message: TurnInputMessage, final: TurnInputMessage): void {
    this.emit({ type: "message_start", message }, true);
    this.emit({ type: "message_end", message: final }, true);
  }

  chunk(chunk: LlmChunk): void {
    const assistant = this.current;
    if (!assistant || this.finalized) return;
    if (chunk instanceof StreamFinishChunk) {
      if (chunk.response.error !== undefined) this.failedResponse = chunk.response;
      return;
    }

    this.startAssistant(assistant);
    if (chunk instanceof TextDeltaChunk || chunk instanceof ThinkingDeltaChunk) {
      if (chunk.index !== this.sourceIndex) this.closeText(assistant);
      this.sourceIndex = chunk.index;
      this.textDelta(assistant, chunk instanceof TextDeltaChunk ? "text" : "thinking", chunk.delta);
      return;
    }
    if (chunk instanceof ToolCallStartChunk) {
      this.closeText(assistant);
      const contentIndex = assistant.content.length;
      assistant.content.push({ type: "toolCall", id: chunk.id, name: chunk.name, arguments: {} });
      this.toolCalls.set(chunk.index, { id: chunk.id, json: "" });
      this.delta(assistant, { type: "toolcall_start", contentIndex, partial: assistant });
      return;
    }
    if (!(chunk instanceof ToolCallDeltaChunk || chunk instanceof ToolCallEndChunk)) return;
    const tool = this.toolCalls.get(chunk.index);
    if (!tool) return;
    const contentIndex = assistant.content.findIndex(
      (block) => block.type === "toolCall" && block.id === tool.id,
    );
    if (contentIndex === -1) return;
    if (chunk instanceof ToolCallDeltaChunk) {
      tool.json += chunk.delta;
      const block = assistant.content[contentIndex];
      if (block?.type === "toolCall") block.arguments = parseStreamingJson(tool.json);
      this.delta(assistant, {
        type: "toolcall_delta",
        contentIndex,
        delta: chunk.delta,
        partial: assistant,
      });
    } else {
      this.toolCalls.delete(chunk.index);
      const toolCall = {
        type: "toolCall" as const,
        id: chunk.block.id,
        name: chunk.block.name,
        arguments: parseToolInput(chunk.block.arguments) ?? {},
      };
      assistant.content[contentIndex] = toolCall;
      this.delta(assistant, { type: "toolcall_end", contentIndex, toolCall, partial: assistant });
    }
  }

  async finishMessage(response: LlmResponse): Promise<LlmResponse> {
    const assistant = this.current;
    if (!assistant || this.finalized) return response;
    stampResponse(response, assistant.timestamp);
    const [message] = toPiMessages([response.message]);
    if (message?.role !== "assistant") return response;
    this.startAssistant(assistant);
    this.closeText(assistant);
    await this.flushExtensionEvents();
    const replacement = await this.getRunner()?.emitMessageEnd({ type: "message_end", message });
    if (replacement?.role === "assistant") {
      const edited = { ...replacement, content: replacement.content ?? [] };
      const native = fromPiAssistant(edited, response.message);
      this.finalize(edited, native.id, true);
      return { ...response, message: native };
    }
    this.finalize(message, response.message.id, true);
    return response;
  }

  async endTurn(
    toolResults: readonly ToolResultMessage[] = [],
    beforeEnd?: BeforeTurnEnd,
    replaceResult?: (before: ToolResultMessage, after: ToolResultMessage) => void,
  ): Promise<void> {
    if (!this.current) return;
    const results: ToolResult[] = [];
    const toolResultEntryIds: string[] = [];
    for (const native of toolResults) {
      const [message] = toPiMessages([native]);
      if (message?.role !== "toolResult") continue;
      this.emit({ type: "message_start", message });
      await this.flushExtensionEvents();
      const replacement = await this.getRunner()?.emitMessageEnd({ type: "message_end", message });
      const edited =
        replacement?.role === "toolResult"
          ? { ...replacement, content: replacement.content ?? [] }
          : undefined;
      if (edited) replaceResult?.(native, replacePiToolResult(native, message, edited));
      const final = edited ?? message;
      results.push(final);
      const entryId = this.project(final, native.id);
      if (entryId) toolResultEntryIds.push(entryId);
      this.emit({ type: "message_end", message: final }, true);
    }
    await this.flushExtensionEvents();
    if (this.messageEntryId) {
      await beforeEnd?.({
        turnIndex: this.turnIndex - 1,
        message: this.current,
        toolResults: results,
        messageEntryId: this.messageEntryId,
        toolResultEntryIds,
      });
    }
    this.emit({ type: "turn_end", message: this.current, toolResults: results });
    this.current = undefined;
  }

  async end(
    aborted: boolean,
    errorMessage?: string,
    beforeEnd?: BeforeTurnEnd,
    willRetry?: () => boolean,
  ): Promise<void> {
    if (this.failedResponse) await this.finishMessage(this.failedResponse);
    this.failedResponse = undefined;
    if (this.current && !this.finalized) {
      const message = { ...this.current, stopReason: aborted ? "aborted" : "error", errorMessage } as PiAssistant;
      await this.flushExtensionEvents();
      const replacement = await this.getRunner()?.emitMessageEnd({ type: "message_end", message });
      this.finalize(
        replacement?.role === "assistant" ? { ...replacement, content: replacement.content ?? [] } : message,
        undefined,
        true,
      );
    }
    await this.endTurn([], beforeEnd);
    const messages = [...this.newMessages];
    await this.getRunner()?.emit({ type: "agent_end", messages });
    this.emit({ type: "agent_end", messages, willRetry: willRetry?.() ?? false });
  }

  async settle(aborted: boolean): Promise<void> {
    await this.flushExtensionEvents();
    await this.getRunner()?.emit({ type: "agent_settled", aborted });
    this.emit({ type: "agent_settled", aborted });
  }

  publishMessage(message: PiMessage, nativeId?: string): void {
    this.emit({ type: "message_start", message });
    this.project(message, nativeId);
    this.emit({ type: "message_end", message });
  }

  private startAssistant(assistant: PiAssistant): void {
    if (this.assistantStarted) return;
    this.assistantStarted = true;
    this.emit({ type: "message_start", message: { ...assistant, content: [] } });
  }

  private finalize(message: PiAssistant, nativeId?: string, messageEndHandled = false): void {
    const assistant = this.current!;
    this.startAssistant(assistant);
    this.closeText(assistant);
    this.current = message;
    this.finalized = true;
    this.emit({ type: "message_end", message }, messageEndHandled);
    const project = () => {
      this.messageEntryId = this.project(message, nativeId);
    };
    if (this.pendingEvents > 0) this.enqueueEvent(project);
    else project();
  }

  private textDelta(assistant: PiAssistant, kind: "thinking" | "text", delta: string): void {
    if (this.open?.kind !== kind) {
      this.closeText(assistant);
      const index = assistant.content.length;
      this.open = { kind, index };
      assistant.content.push(
        kind === "text" ? { type: "text", text: "" } : { type: "thinking", thinking: "" },
      );
      this.delta(assistant, {
        type: kind === "text" ? "text_start" : "thinking_start",
        contentIndex: index,
        partial: assistant,
      });
    }
    const contentIndex = this.open!.index;
    const block = assistant.content[contentIndex];
    if (block?.type === "text") {
      block.text += delta;
      this.delta(assistant, { type: "text_delta", contentIndex, delta, partial: assistant });
    } else if (block?.type === "thinking") {
      block.thinking += delta;
      this.delta(assistant, { type: "thinking_delta", contentIndex, delta, partial: assistant });
    }
  }

  private closeText(assistant: PiAssistant): void {
    if (!this.open) return;
    const contentIndex = this.open.index;
    const block = assistant.content[contentIndex];
    if (block?.type === "text") {
      this.delta(assistant, {
        type: "text_end",
        contentIndex,
        content: block.text,
        partial: assistant,
      });
    } else if (block?.type === "thinking") {
      this.delta(assistant, {
        type: "thinking_end",
        contentIndex,
        content: block.thinking,
        partial: assistant,
      });
    }
    this.open = undefined;
  }

  private delta(assistant: PiAssistant, assistantMessageEvent: AssistantUpdate): void {
    this.emit({ type: "message_update", message: assistant, assistantMessageEvent });
  }
}

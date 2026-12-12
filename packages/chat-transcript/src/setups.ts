import { AgentLoop, SupplementaryField } from "@harness/agent-loop";
import { ChatControlService, isPendingUserInput } from "@harness/chat-control";
import { Context } from "@harness/context";
import { defineSetup, inject } from "@harness/di";
import {
  AssistantMessage,
  BlockChunk,
  ContentBlock,
  LlmChunk,
  MessageMeta,
  type Message,
  StreamStartChunk,
  ToolCallBlock,
  ToolResultMessage,
} from "@harness/llm";
import { useAgentLoopRetryErrorHook } from "@harness/llm-retry/setups";
import { RpcServerService } from "@harness/rpc";
import { SessionManager } from "@harness/session-manager";
import { StreamServerService } from "@harness/stream";
import { NestedToolCaller, ToolCallService } from "@harness/tool-call";
import { watch } from "reactivity";
import { ChatTranscriptRpcContract, ChatTranscriptStreamContract } from "./contract.ts";
import { ChatTranscriptService } from "./index.ts";
import {
  ChatChunkEvent,
  ChatDurationField,
  ChatResetDraftEvent,
  ChatStreamEvent,
  ChatToolEndEvent,
  ChatToolOutputEvent,
  ChatToolStartEvent,
  NestedToolCallsField,
  type NestedToolCallEntry,
} from "./types.ts";

const initialPendingByContext = new WeakMap<Context, WeakSet<Message>>();
const stepStartedAtByLoop = new WeakMap<AgentLoop, number>();

export const useChatTranscriptPendingWatch = defineSetup(() => {
  const transcript = inject(ChatTranscriptService);
  const context = inject(Context);
  const control = inject(ChatControlService);
  if (!initialPendingByContext.has(context)) {
    initialPendingByContext.set(context, new WeakSet(context.pending.messages));
  }
  watch(
    () => [...context.pending.messages],
    (items) => {
      if (!control.isRunning.value) return;
      const initial = initialPendingByContext.get(context);
      for (const message of items) {
        if (initial?.has(message)) continue;
        if (message.meta.get(SupplementaryField) === true) continue;
        if (message instanceof AssistantMessage || message instanceof ToolResultMessage) continue;
        transcript.publish(message);
      }
    },
    { flush: "sync" },
  );
});

export const useChatTranscriptRunWatch = defineSetup(() => {
  const transcript = inject(ChatTranscriptService);
  const context = inject(Context);
  const control = inject(ChatControlService);
  watch(
    () => control.isRunning.value,
    (running, wasRunning) => {
      if (running && !wasRunning) {
        initialPendingByContext.set(context, new WeakSet(context.pending.messages));
        transcript.beginRun(context.pending.index);
      }
    },
    { immediate: true, flush: "sync" },
  );
});

export const useChatTranscriptRunEndHook = defineSetup(() => {
  const transcript = inject(ChatTranscriptService);
  inject(ChatControlService).hooks.runEnd.use((end, next) => {
    transcript.endRun(end);
    next();
  });
});

export const useChatTranscriptRetryErrorHook = defineSetup(() => {
  const transcript = inject(ChatTranscriptService);
  useAgentLoopRetryErrorHook({
    onRetry: () => transcript.emit(ChatResetDraftEvent.create()),
  });
});

export const useChatTranscriptToolOutputHook = defineSetup(() => {
  const transcript = inject(ChatTranscriptService);
  inject(ToolCallService).hooks.streamOutput.use(({ callId, delta }, next) => {
    transcript.emit(ChatToolOutputEvent.create({ id: callId, delta }));
    return next();
  });
});

export const useChatTranscriptNestedToolHook = defineSetup(() => {
  const transcript = inject(ChatTranscriptService);
  const activeNestedByParent = new Map<string, Map<string, NestedToolCallEntry>>();
  inject(ToolCallService).hooks.execute.use(async (input, next) => {
    transcript.emit(ChatToolStartEvent.create({ call: input.call, caller: input.caller }));
    if (input.caller instanceof NestedToolCaller) {
      const parentId = input.caller.parentCallId;
      const serializedCall = ContentBlock.serialize(input.call);
      let entries = activeNestedByParent.get(parentId);
      if (!entries) {
        entries = new Map();
        activeNestedByParent.set(parentId, entries);
      }
      entries.set(input.call.id, { call: serializedCall });

      const result = await next(input);
      entries.set(input.call.id, { call: serializedCall, result: Message.serialize(result) });
      transcript.emit(ChatToolEndEvent.create({ result, caller: input.caller }));
      return result;
    }

    const result = await next(input);
    transcript.emit(ChatToolEndEvent.create({ result, caller: input.caller }));
    const collected = activeNestedByParent.get(input.call.id);
    if (!collected || collected.size === 0) return result;
    activeNestedByParent.delete(input.call.id);
    return ToolResultMessage.create({
      toolCallId: result.toolCallId,
      toolName: result.toolName,
      content: result.content,
      isError: result.isError,
      pending: result.pending,
      meta: new MessageMeta(result.meta).set(NestedToolCallsField, [...collected.values()]),
    });
  });
});

export const useChatTranscriptBatchHook = defineSetup(() => {
  const transcript = inject(ChatTranscriptService);
  inject(Context).hooks.batch.use((messages, next) => {
    const batch = next(messages);
    for (const message of batch.messages) {
      if (isPendingUserInput(message)) {
        transcript.publish(message);
      }
    }
    return batch;
  });
});

export const useChatTranscriptStreamChunkHook = defineSetup(() => {
  const transcript = inject(ChatTranscriptService);
  const loop = inject(AgentLoop);
  loop.hooks.streamChunk.use((chunk, next) => {
    if (chunk instanceof StreamStartChunk) {
      stepStartedAtByLoop.set(loop, Date.now());
    } else if (chunk instanceof BlockChunk) {
      transcript.emit(ChatChunkEvent.create({ chunk }));
    }
    return next();
  });
});

export const useChatTranscriptOutputHook = defineSetup(() => {
  const transcript = inject(ChatTranscriptService);
  const context = inject(Context);
  const loop = inject(AgentLoop);
  loop.hooks.handleOutput.use(async ({ response }, next) => {
    await next();
    const startedAt = stepStartedAtByLoop.get(loop) ?? Date.now();
    response.message.meta.set(ChatDurationField, Date.now() - startedAt);
    transcript.publish(response.message);
    const callIds = new Set(
      response.message.content
        .filter((block): block is ToolCallBlock => block instanceof ToolCallBlock)
        .map((block) => block.id),
    );
    for (const message of context.pending.messages) {
      if (message instanceof ToolResultMessage && callIds.has(message.toolCallId)) {
        transcript.publish(message);
      }
    }
  });
});

export const useChatTranscriptRpcHandlers = defineSetup(() => {
  inject(SessionManager).hooks.setup.use((_, next) => {
    const transcript = inject(ChatTranscriptService);
    inject(RpcServerService).useHandlers(ChatTranscriptRpcContract, {
      loadMessages: (input) => transcript.loadMessages(input),
    });
    next();
  });
});

export const useChatTranscriptStreamHandlers = defineSetup(() => {
  inject(SessionManager).hooks.setup.use((_, next) => {
    const transcript = inject(ChatTranscriptService);
    inject(StreamServerService).useHandlers(ChatTranscriptStreamContract, {
      async *subscribe(_, signal) {
        for await (const event of transcript.subscribe(signal)) {
          yield ChatStreamEvent.serialize(event);
        }
      },
    });
    next();
  });
});

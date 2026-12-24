import { useAccessGuard } from "@harness/access";
import { AgentLoop } from "@harness/agent-loop";
import { defineSetup, inject } from "@harness/di";
import { SessionReadCapability } from "@harness/session-manager/access";
import {
  ContentBlock,
  Message,
  MessageMeta,
  StreamStartChunk,
  ToolResultMessage,
  type ToolCallId,
} from "@harness/llm";
import { RpcServerService } from "@harness/rpc";
import { StreamServerService } from "@harness/stream";
import { NestedToolCaller, ToolCallService } from "@harness/tool-call";
import { ChatTranscriptRpcContract, ChatTranscriptStreamContract } from "./contract.ts";
import { ChatTranscriptService } from "./index.ts";
import {
  ChatDurationField,
  ChatTranscriptEvent,
  NestedToolCallsField,
  type NestedToolCallEntry,
} from "./types.ts";

const stepStartedAtByLoop = new WeakMap<AgentLoop, number>();

export const useChatTranscriptStreamChunkHook = defineSetup(() => {
  const loop = inject(AgentLoop);
  loop.hooks.streamChunk.use((chunk, next) => {
    if (chunk instanceof StreamStartChunk) stepStartedAtByLoop.set(loop, Date.now());
    return next();
  });
});

export const useChatTranscriptOutputHook = defineSetup(() => {
  const transcript = inject(ChatTranscriptService);
  const loop = inject(AgentLoop);
  loop.hooks.handleOutput.use(async ({ response }, next) => {
    const startedAt = stepStartedAtByLoop.get(loop) ?? Date.now();
    response.message.meta.set(ChatDurationField, Date.now() - startedAt);
    transcript.refresh();
    await next();
  });
});

// Records nested tool calls on the parent result so the transcript can render them beneath it.
export const useChatTranscriptToolCallHook = defineSetup(() => {
  const activeNestedByParent = new Map<ToolCallId, Map<ToolCallId, NestedToolCallEntry>>();
  inject(ToolCallService).hooks.execute.use(async (input, next) => {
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
      return result;
    }

    const result = await next(input);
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

export const useChatTranscriptRpcHandlers = defineSetup(() => {
  const transcript = inject(ChatTranscriptService);
  useAccessGuard([ChatTranscriptRpcContract.endpoints.loadMessages.route], (a) =>
    a.can(SessionReadCapability.create()),
  );
  inject(RpcServerService).useHandlers(ChatTranscriptRpcContract, {
    loadMessages: (input) => transcript.loadMessages(input),
  });
});

export const useChatTranscriptStreamHandlers = defineSetup(() => {
  const transcript = inject(ChatTranscriptService);
  useAccessGuard(ChatTranscriptStreamContract.endpoints.subscribe.route, (a) =>
    a.can(SessionReadCapability.create()),
  );
  inject(StreamServerService).useHandlers(ChatTranscriptStreamContract, {
    async *subscribe(_, { signal }) {
      for await (const update of transcript.subscribe(signal)) {
        yield ChatTranscriptEvent.serialize(update);
      }
    },
  });
});

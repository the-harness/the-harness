import { AgentLoop } from "@harness/agent-loop";
import { Context } from "@harness/context";
import { defineSetup, inject } from "@harness/di";
import {
  AssistantMessage,
  ContextOverflowErrorInfo,
  type Message,
  SystemMessage,
  ToolCallBlock,
  ToolResultMessage,
  type ToolCallId,
} from "@harness/llm";
import {
  PiCompactionService,
  type UseCompactionOptions,
} from "./index.ts";

function sanitizeTailMessages(messages: readonly Message[]): Message[] {
  const systemMessages: Message[] = [];
  let start = 0;
  while (start < messages.length) {
    const message = messages[start]!;
    if (message instanceof SystemMessage) {
      systemMessages.push(message);
    } else if (!(message instanceof ToolResultMessage)) {
      break;
    }
    start += 1;
  }
  const sliced = messages.slice(start);
  if (sliced.length > 0 && sliced[0] instanceof AssistantMessage) {
    const first = sliced[0];
    const resolvedIds = new Set<ToolCallId>();
    for (let i = 1; i < sliced.length; i++) {
      const msg = sliced[i]!;
      if (msg instanceof AssistantMessage) break;
      if (msg instanceof ToolResultMessage) {
        resolvedIds.add(msg.toolCallId);
      }
    }
    const filteredContent = first.content.filter(
      (block) => !(block instanceof ToolCallBlock) || resolvedIds.has(block.id),
    );
    if (filteredContent.length === 0) {
      return [...systemMessages, ...sliced.slice(1)];
    }
    if (filteredContent.length !== first.content.length) {
      const nextFirst = Object.create(Object.getPrototypeOf(first)) as AssistantMessage;
      Object.assign(nextFirst, first, { content: filteredContent });
      sliced[0] = nextFirst;
    }
  }
  return [...systemMessages, ...sliced];
}

export const useCompactionConstructMessagesHook = defineSetup(
  (options: UseCompactionOptions = {}) => {
    const compaction = inject(PiCompactionService);
    const context = inject(Context);

    inject(AgentLoop).hooks.constructMessages.use(async (input, next) => {
      const { context: ctx, signal } = input;
      const lastIndex = context.length - 1;
      const maxTokens = compaction.maxActiveTokens ?? options.maxTokens;
      const backgroundTokens = compaction.backgroundTokens ?? options.backgroundTokens ?? 32768;
      if (!input.readOnly && compaction.autoEnabled && maxTokens !== undefined && lastIndex > 0) {
        const activeSize = await compaction.estimateActiveSize(lastIndex);
        if (activeSize > maxTokens) {
          await compaction.compact(undefined, {
            reason: "threshold",
            signal,
            keepRecentTokens: options.keepRecentTokens,
          });
        } else if (backgroundTokens > 0 && activeSize > maxTokens - backgroundTokens) {
          void compaction
            .compact(undefined, { reason: "threshold", keepRecentTokens: options.keepRecentTokens })
            .catch(() => {});
        }
      }
      const nextHandler = await next(input);
      return async (entry) => {
        const slice = await compaction.slices.get(entry.message.id);
        if (slice === undefined || slice.to !== entry.index || slice.from !== 0) {
          return nextHandler(entry);
        }
        ctx.complete([...slice.systemMessages, ...slice.messages], sanitizeTailMessages);
      };
    });
  },
);

export const useCompactionHandleErrorHook = defineSetup(() => {
  const compaction = inject(PiCompactionService);
  const context = inject(Context);

  inject(AgentLoop).hooks.handleError.use(async ({ error }, next) => {
    if (!compaction.autoEnabled || !(error instanceof ContextOverflowErrorInfo)) {
      return next();
    }
    const targetIndex = context.length - 1;
    const slice = await compaction.latestSlice();
    const startIndex = slice !== undefined ? slice.to + 1 : 0;
    if (targetIndex < startIndex) {
      return next();
    }
    const compacted = await compaction
      .compact(targetIndex, { reason: "overflow" })
      .catch(() => undefined);
    if (compacted === undefined || compacted.to < targetIndex) {
      return next();
    }
  });
});

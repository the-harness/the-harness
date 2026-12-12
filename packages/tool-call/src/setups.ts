import { AgentLoop, SupplementaryField } from "@harness/agent-loop";
import { Context } from "@harness/context";
import { defineSetup, inject, optionalInject } from "@harness/di";
import {
  MessageMeta,
  TextBlock,
  ToolCallBlock,
  type ToolDeclaration,
} from "@harness/llm";
import { AddToolMessage, compactToolMessages, RemoveToolMessage } from "@harness/llm-tool-update";
import { RpcServerService } from "@harness/rpc";
import { SessionManager } from "@harness/session-manager";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { ToolCallRpcContract, ToolCallStateSyncContract } from "./contract.ts";
import { ToolCallService } from "./toolCallService.ts";

const lastCompactionAnchorByLoop = new WeakMap<AgentLoop, string | undefined>();

export const useToolCallBatchDedupHook = defineSetup(() => {
  inject(Context).hooks.batch.use((messages, next) =>
    next(ToolCallService.deduplicateMessages(messages)),
  );
});

export const useToolCallDeclarationsHook = defineSetup(() => {
  const toolCall = inject(ToolCallService);
  const context = inject(Context);
  inject(AgentLoop).hooks.batchMessages.use(async (history, next) => {
    const activeTools = new Map<string, ToolDeclaration>();
    for (const msg of [...history, ...context.pending.messages]) {
      if (msg instanceof AddToolMessage) {
        activeTools.set(msg.tool.name, msg.tool);
      } else if (msg instanceof RemoveToolMessage) {
        activeTools.delete(msg.toolName);
      }
    }
    const desiredTools = toolCall.tools.map((tool) => tool.declaration());
    const desiredMap = new Map(desiredTools.map((tool) => [tool.name, tool]));
    for (const tool of desiredTools) {
      const existing = activeTools.get(tool.name);
      if (existing === undefined || JSON.stringify(existing) !== JSON.stringify(tool)) {
        context.pending.messages.push(
          AddToolMessage.create({
            tool,
            content: [TextBlock.create({ text: JSON.stringify(tool) })],
            meta: new MessageMeta().set(SupplementaryField, true),
          }),
        );
      }
    }
    for (const name of activeTools.keys()) {
      if (!desiredMap.has(name)) {
        context.pending.messages.push(
          RemoveToolMessage.create({
            toolName: name,
            content: [],
            meta: new MessageMeta().set(SupplementaryField, true),
          }),
        );
      }
    }
    return ToolCallService.reorderResults(await next(history));
  });
});

export const useToolCallExecuteHook = defineSetup(() => {
  const toolCall = inject(ToolCallService);
  const context = inject(Context);
  inject(AgentLoop).hooks.handleOutput.use(async ({ response, signal }, next) => {
    const calls = response.message.content.filter(
      (block): block is ToolCallBlock => block instanceof ToolCallBlock,
    );
    if (calls.length > 0) {
      const results = await toolCall.execute(calls, { abortSignal: signal });
      context.pending.messages.push(...results);
    }
    await next();
  });
});

export const useToolCallCompaction = defineSetup(() => {
  const toolCall = inject(ToolCallService);
  const loop = inject(AgentLoop);
  loop.hooks.batchMessages.use(async (history, next) => {
    const messages = await next(history);
    const anchorId = messages.find(
      (msg) => !(msg instanceof AddToolMessage) && !(msg instanceof RemoveToolMessage),
    )?.id;

    const prevAnchor = lastCompactionAnchorByLoop.get(loop);
    const prefixChanged = prevAnchor !== undefined && anchorId !== prevAnchor;
    lastCompactionAnchorByLoop.set(loop, anchorId);

    if (!prefixChanged) {
      return messages;
    }

    const registered = new Set(toolCall.tools.map((tool) => tool.name));
    return compactToolMessages(messages, registered);
  });
});

export const useToolCallStateSyncHandlers = defineSetup(() => {
  inject(SessionManager).hooks.setup.use((_, next) => {
    const releasableHost =
      optionalInject(ToolCallService)?.releasableCallIdsHost ?? new SyncedValueHost<string[]>([]);
    inject(StateSyncServerService).useHandlers(ToolCallStateSyncContract, {
      releasableCallIds: () => releasableHost,
    });
    next();
  });
});

export const useToolCallRpcHandlers = defineSetup(() => {
  inject(SessionManager).hooks.setup.use((_, next) => {
    const toolCall = optionalInject(ToolCallService);
    inject(RpcServerService).useHandlers(ToolCallRpcContract, {
      release: (input) => toolCall?.release(input.callId) ?? false,
    });
    next();
  });
});

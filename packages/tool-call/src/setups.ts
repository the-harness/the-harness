import { useAccessGuard } from "@harness/access";
import { brand } from "@harness/brand";
import { AgentLoop } from "@harness/agent-loop";
import { Context } from "@harness/context";
import { ContextSizeService } from "@harness/context-size";
import { ContextUsageService, SystemContextBreakdownItem } from "@harness/context-usage";
import { defineSetup, inject, optionalInject, useSetup } from "@harness/di";
import { ModelInput } from "@harness/model-input";
import { ImageStorageService } from "@harness/image-storage";
import {
  AssistantMessage,
  TextBlock,
  ToolCallBlock,
  ToolResultMessage,
  type Message,
  type MessageId,
  type ToolCallId,
  type ToolDeclaration,
} from "@harness/llm";
import { AddToolMessage, compactToolMessages, RemoveToolMessage } from "@harness/llm-tool-update";
import { getCurrentScope } from "reactivity";
import { RpcServerService } from "@harness/rpc";
import { SessionRuntimeManager } from "@harness/session-runtime";
import {
  SessionControlCapability,
  SessionReadCapability,
} from "@harness/session-manager/access";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { ToolCallRpcContract, ToolCallStateSyncContract } from "./contract.ts";
import { ToolCallService } from "./toolCallService.ts";
import { ToolsContextBreakdownItem } from "./variants.ts";

const lastCompactionAnchorByInput = new WeakMap<ModelInput, MessageId | undefined>();

// Request-only: a call without a result (a step still running, or one cut off by a crash) gets a
// placeholder right after its assistant message, so the request stays valid without new records.
function closeUnansweredCalls(messages: readonly Message[]): readonly Message[] {
  const answered = new Set<string>();
  for (const message of messages) {
    if (message instanceof ToolResultMessage) answered.add(message.toolCallId);
  }
  const out: Message[] = [];
  for (const message of messages) {
    out.push(message);
    if (!(message instanceof AssistantMessage)) continue;
    for (const block of message.content) {
      if (!(block instanceof ToolCallBlock) || answered.has(block.id)) continue;
      answered.add(block.id);
      out.push(
        ToolResultMessage.create({
          id: brand<MessageId>(`${message.id}:${block.id}:unanswered`),
          toolCallId: block.id,
          toolName: block.name,
          content: [
            TextBlock.create({ text: "The tool call was interrupted before it returned a result." }),
          ],
          isError: true,
        }),
      );
    }
  }
  return out;
}

export const useToolCallBatchDedupHook = defineSetup(() => {
  const context = inject(Context);
  inject(ModelInput).hooks.build.use((history, next) => {
    const deduped = ToolCallService.deduplicateMessages(context.pending);
    if (deduped.length !== context.pending.length) {
      context.pending.splice(0, context.pending.length, ...deduped);
    }
    return next(history);
  });
});

export const useToolCallDeclarationsHook = defineSetup(() => {
  const toolCall = inject(ToolCallService);
  const context = inject(Context);
  inject(ModelInput).hooks.build.use(async (history, next) => {
    const activeTools = new Map<string, ToolDeclaration>();
    for (const msg of [...history, ...context.pending]) {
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
        context.pending.push(
          AddToolMessage.create({
            tool,
            content: [TextBlock.create({ text: JSON.stringify(tool) })],
          }),
        );
      }
    }
    for (const name of activeTools.keys()) {
      if (!desiredMap.has(name)) {
        context.pending.push(
          RemoveToolMessage.create({
            toolName: name,
            content: [],
          }),
        );
      }
    }
    return closeUnansweredCalls(ToolCallService.reorderResults(await next(history)));
  });
});

export const useToolCallExecuteHook = defineSetup(() => {
  const toolCall = inject(ToolCallService);
  const context = inject(Context);
  const images = optionalInject(ImageStorageService);
  const owner = getCurrentScope();
  inject(AgentLoop).hooks.handleOutput.use(async ({ response, signal }, next) => {
    if (response.error === undefined) {
      const calls = response.message.content.filter(
        (block): block is ToolCallBlock => block instanceof ToolCallBlock,
      );
      await Promise.all(
        calls.map(async (call) => {
          const [result] = await toolCall.execute([call], { abortSignal: signal });
          if (!result || !owner?.active) return;
          const stored = images && !signal.aborted ? await images.persistMessage(result) : result;
          if (owner?.active) context.pending.push(stored);
        }),
      );
    }
    if (!signal.aborted) await next();
  });
});

export const useToolCallCompaction = defineSetup(() => {
  const toolCall = inject(ToolCallService);
  const input = inject(ModelInput);
  input.hooks.build.use(async (history, next) => {
    const messages = await next(history);
    const anchorId = messages.find(
      (msg) => !(msg instanceof AddToolMessage) && !(msg instanceof RemoveToolMessage),
    )?.id;

    const prevAnchor = lastCompactionAnchorByInput.get(input);
    const prefixChanged = prevAnchor !== undefined && anchorId !== prevAnchor;
    lastCompactionAnchorByInput.set(input, anchorId);

    if (!prefixChanged) {
      return messages;
    }

    const registered = new Set(toolCall.tools.map((tool) => tool.name));
    return compactToolMessages(messages, registered);
  });
});

export const useToolCallContextUsageHook = defineSetup(() => {
  const contextUsage = optionalInject(ContextUsageService);
  if (contextUsage === undefined) return;
  const contextSize = inject(ContextSizeService);

  contextUsage.hooks.breakdown.use((messages, next) => {
    const activeTools = new Map<string, ToolDeclaration>();
    const remaining: Message[] = [];
    for (const msg of messages) {
      if (msg instanceof AddToolMessage) {
        activeTools.set(msg.tool.name, msg.tool);
      } else if (msg instanceof RemoveToolMessage) {
        activeTools.delete(msg.toolName);
      } else {
        remaining.push(msg);
      }
    }
    let toolTokens = 0;
    for (const tool of activeTools.values()) {
      toolTokens += contextSize.sizeOfTool(tool);
    }
    const items = next(remaining);
    if (toolTokens <= 0) return items;
    const toolItem = ToolsContextBreakdownItem.create({ tokens: toolTokens });
    const systemIndex = items.findIndex((entry) => entry instanceof SystemContextBreakdownItem);
    if (systemIndex < 0) return [toolItem, ...items];
    return [...items.slice(0, systemIndex + 1), toolItem, ...items.slice(systemIndex + 1)];
  });
});

export const useToolCallStateSyncHandlers = defineSetup(() => {
  inject(SessionRuntimeManager).hooks.setup.use((_, next) => {
    useSetup(() => {
      const releasableHost =
        optionalInject(ToolCallService)?.releasableCallIdsHost ?? new SyncedValueHost<ToolCallId[]>([]);
      useAccessGuard(ToolCallStateSyncContract.endpoints.releasableCallIds.readRoute, (a) =>
        a.can(SessionReadCapability.create()),
      );
      inject(StateSyncServerService).useHandlers(ToolCallStateSyncContract, {
        releasableCallIds: () => releasableHost,
      });
    });
    next();
  });
});

export const useToolCallRpcHandlers = defineSetup(() => {
  inject(SessionRuntimeManager).hooks.setup.use((_, next) => {
    useSetup(() => {
      const toolCall = optionalInject(ToolCallService);
      useAccessGuard(ToolCallRpcContract.endpoints.release.route, (a) =>
        a.can(SessionControlCapability.create()),
      );
      inject(RpcServerService).useHandlers(ToolCallRpcContract, {
        release: (input) => toolCall?.release(input.callId) ?? false,
      });
    });
    next();
  });
});

import {
  ContentMessage,
  DeveloperMessage,
  SystemMessage,
  TextBlock,
  UserMessage,
  type Message,
  type ToolDeclaration,
} from "@harness/llm";
import { LlmModelInfo } from "@harness/model";
import { variant } from "@harness/variants";
import { z } from "zod";

export type ToolUpdateMode = "in-history" | "addition-only";

export const ModelToolUpdateField = LlmModelInfo.defineField(
  "core:llm-tool-update:tool-update",
  z.enum(["in-history", "addition-only"]),
);

@variant("core:tool-call:add-tool")
export class AddToolMessage extends ContentMessage {
  declare readonly tool: ToolDeclaration;
  override readonly triggersStep: boolean = false;
}

@variant("core:tool-call:remove-tool")
export class RemoveToolMessage extends ContentMessage {
  declare readonly toolName: string;
  override readonly triggersStep: boolean = false;
}

export interface ProjectedToolUpdates {
  readonly messages: readonly Message[];
  readonly tools: readonly ToolDeclaration[];
  readonly deferredToolNames: ReadonlySet<string>;
}

function sameToolSchema(left: ToolDeclaration, right: ToolDeclaration): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function toolNotice(text: string, asUserReminder: boolean): Message {
  return asUserReminder
    ? UserMessage.create({ content: [TextBlock.create({ text: `<system-reminder>${text}</system-reminder>` })] })
    : DeveloperMessage.create({ content: [TextBlock.create({ text })] });
}

export function projectToolUpdates(
  messages: readonly Message[],
  mode: ToolUpdateMode | undefined,
): ProjectedToolUpdates {
  if (!messages.some((m) => m instanceof AddToolMessage || m instanceof RemoveToolMessage)) {
    return { messages, tools: [], deferredToolNames: new Set() };
  }

  const leading = new Map<string, ToolDeclaration>();
  const deferred = new Map<string, ToolDeclaration>();
  const active = new Set<string>();
  const projected: Message[] = [];
  let inConversation = false;

  for (const msg of messages) {
    if (!(msg instanceof AddToolMessage) && !(msg instanceof RemoveToolMessage)) {
      if (!(msg instanceof SystemMessage) && !(msg instanceof DeveloperMessage)) {
        inConversation = true;
      }
      projected.push(msg);
      continue;
    }

    if (msg instanceof RemoveToolMessage) {
      if (!inConversation) {
        leading.delete(msg.toolName);
        active.delete(msg.toolName);
      } else if (active.delete(msg.toolName)) {
        projected.push(
          mode === "in-history"
            ? msg
            : toolNotice(`The following tools are no longer available. Do not call them: ${msg.toolName}`, mode === undefined),
        );
      }
      continue;
    }

    const { tool } = msg;
    if (!inConversation || mode === undefined || leading.size === 0) {
      const prev = leading.get(tool.name) ?? deferred.get(tool.name);
      if (inConversation && prev !== undefined && sameToolSchema(prev, tool)) {
        if (!active.has(tool.name)) {
          active.add(tool.name);
          projected.push(toolNotice(`The following tools are available again: ${tool.name}`, mode === undefined));
        }
      } else {
        leading.set(tool.name, tool);
        active.add(tool.name);
      }
      continue;
    }

    const prev = leading.get(tool.name) ?? deferred.get(tool.name);
    const sameSchema = prev !== undefined && sameToolSchema(prev, tool);
    if (sameSchema && active.has(tool.name)) continue;

    if (sameSchema && mode === "addition-only") {
      active.add(tool.name);
      projected.push(toolNotice(`The following tools are available again: ${tool.name}`, false));
      continue;
    }

    if (!sameSchema) {
      if (leading.has(tool.name)) leading.set(tool.name, tool);
      else deferred.set(tool.name, tool);
    }
    active.add(tool.name);
    projected.push(msg);
  }

  const sortedLeading = [...leading.values()].sort((a, b) => a.name.localeCompare(b.name));
  const tools = [...sortedLeading, ...deferred.values()];

  return {
    messages: projected,
    tools,
    deferredToolNames: new Set(deferred.keys()),
  };
}

export function compactToolMessages(
  messages: readonly Message[],
  registeredToolNames?: ReadonlySet<string>,
): Message[] {
  const activeByTool = new Map<string, AddToolMessage>();
  const rest: Message[] = [];
  for (const msg of messages) {
    if (msg instanceof AddToolMessage) {
      activeByTool.set(msg.tool.name, msg);
    } else if (msg instanceof RemoveToolMessage) {
      activeByTool.delete(msg.toolName);
    } else {
      rest.push(msg);
    }
  }
  if (registeredToolNames !== undefined) {
    for (const name of activeByTool.keys()) {
      if (!registeredToolNames.has(name)) {
        activeByTool.delete(name);
      }
    }
  }
  return [...activeByTool.values(), ...rest];
}

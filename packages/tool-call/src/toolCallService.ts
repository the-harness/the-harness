import { AgentLoop, SupplementaryField } from "@harness/agent-loop";
import { Context } from "@harness/context";
import { inject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import {
  AssistantMessage,
  MessageMeta,
  TextBlock,
  ToolCallBlock,
  ToolResultMessage,
  FreeformToolDeclaration,
  FunctionToolDeclaration,
  type ContentBlock,
  type Message,
  type ToolDeclaration,
  type ToolGrammar,
} from "@harness/llm";
import { AddToolMessage, compactToolMessages, RemoveToolMessage } from "@harness/llm-tool-update";
import { ExtensibleVariants, variant } from "@harness/variants";
import {
  getCurrentScope,
  onScopeDispose,
  shallowReactive,
  shallowReadonly,
  toRaw,
} from "reactivity";
import { z, type ZodType } from "zod";

export { AddToolMessage, RemoveToolMessage };

export interface ToolOutputChunk {
  readonly callId: string;
  readonly delta: string;
}

// Extensible through effect-scoped tool call hooks.
export interface ToolCallHooks {
  readonly streamOutput: HookSlot<ToolOutputChunk>;
  readonly execute: HookSlot<ToolCallInput, Promise<ToolResultMessage>>;
}

export interface ToolCallInput {
  readonly call: ToolCallBlock;
  readonly abortSignal: AbortSignal;
  readonly steerSignal: AbortSignal;
}

export interface ToolExecutionContext {
  readonly callId: string;
  readonly abortSignal: AbortSignal;
  readonly acceptRelease: () => AbortSignal;
  readonly reportOutput: (delta: string) => void;
}

export type ToolOutput = Promise<readonly ContentBlock[]> | readonly ContentBlock[];

export abstract class ToolDefinition extends ExtensibleVariants {
  declare readonly name: string;

  /** 模型可见声明。 */
  abstract declaration(): ToolDeclaration;

  /** 把本次调用变成具体变体的入参并执行。 */
  abstract invoke(call: ToolCallBlock, ctx: ToolExecutionContext): ToolOutput | Promise<ToolOutput>;
}

function parseInput(parameters: ZodType, call: ToolCallBlock): unknown {
  const parsed = parameters.safeParse(parsedArguments(call));
  if (!parsed.success) {
    throw new Error(`invalid tool arguments: ${parsed.error.message}`);
  }
  return parsed.data;
}

@variant("core:tool-call:tool:zod")
export class ZodToolDefinition<
  TParameters extends ZodType = ZodType,
> extends ToolDefinition {
  declare readonly name: string;
  declare readonly description: string;
  declare readonly parameters: TParameters;
  declare readonly execute: (input: z.infer<TParameters>, ctx: ToolExecutionContext) => ToolOutput;

  declaration(): ToolDeclaration {
    return FunctionToolDeclaration.create({
      name: this.name,
      description: this.description,
      parameters: z.toJSONSchema(this.parameters) as Record<string, unknown>,
    });
  }

  invoke(call: ToolCallBlock, ctx: ToolExecutionContext): ToolOutput {
    return this.execute(parseInput(this.parameters, call) as z.infer<TParameters>, ctx);
  }
}

@variant("core:tool-call:tool:freeform")
export class FreeformToolDefinition extends ToolDefinition {
  declare readonly description: string;
  declare readonly grammar?: ToolGrammar;
  declare readonly execute: (input: string, ctx: ToolExecutionContext) => ToolOutput;

  declaration(): ToolDeclaration {
    return FreeformToolDeclaration.create({
      name: this.name,
      description: this.description,
      grammar: this.grammar,
    });
  }

  invoke(call: ToolCallBlock, ctx: ToolExecutionContext): ToolOutput {
    return this.execute(call.arguments, ctx);
  }
}

export function functionTool<TParameters extends ZodType = ZodType>(options: {
  readonly name: string;
  readonly description: string;
  readonly parameters: TParameters;
  execute(input: z.infer<TParameters>, ctx: ToolExecutionContext): ToolOutput;
}): ToolDefinition {
  return new ZodToolDefinition<TParameters>(options);
}

export function freeformTool(options: {
  readonly name: string;
  readonly description: string;
  readonly grammar?: ToolGrammar;
  execute(input: string, ctx: ToolExecutionContext): ToolOutput;
}): ToolDefinition {
  return new FreeformToolDefinition(options);
}

function parsedArguments(call: ToolCallBlock): unknown {
  try {
    return call.arguments.trim() === "" ? {} : JSON.parse(call.arguments);
  } catch (error) {
    throw new Error(`invalid tool arguments: ${formatError(error)}`);
  }
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function makeErrorResult(call: ToolCallBlock, text: string): ToolResultMessage {
  return ToolResultMessage.create({
    toolCallId: call.id,
    toolName: call.name,
    content: [TextBlock.create({ text })],
    isError: true,
  });
}

function deduplicateToolMessages(messages: readonly Message[]): Message[] {
  const firstByTool = new Map<string, AddToolMessage | RemoveToolMessage>();
  const lastIndexByTool = new Map<string, number>();

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]!;
    if (!(msg instanceof AddToolMessage) && !(msg instanceof RemoveToolMessage)) continue;
    const name = msg instanceof AddToolMessage ? msg.tool.name : msg.toolName;
    if (!firstByTool.has(name)) firstByTool.set(name, msg);
    lastIndexByTool.set(name, i);
  }

  return messages.filter((msg, i) => {
    if (!(msg instanceof AddToolMessage) && !(msg instanceof RemoveToolMessage)) return true;
    const name = msg instanceof AddToolMessage ? msg.tool.name : msg.toolName;
    if (lastIndexByTool.get(name) !== i) return false;
    return !(firstByTool.get(name) instanceof AddToolMessage && msg instanceof RemoveToolMessage);
  });
}

function reorderToolResults(messages: readonly Message[]): Message[] {
  const result: Message[] = [];
  for (let i = 0; i < messages.length;) {
    const current = messages[i++]!;
    result.push(current);
    if (!(current instanceof AssistantMessage)) continue;

    const callIds = current.content
      .filter((b): b is ToolCallBlock => b instanceof ToolCallBlock)
      .map((b) => b.id);
    if (callIds.length === 0) continue;

    const expectedSet = new Set(callIds);
    const byCallId = new Map<string, ToolResultMessage[]>();
    const others: Message[] = [];

    while (i < messages.length && !(messages[i] instanceof AssistantMessage)) {
      const msg = messages[i++]!;
      if (msg instanceof ToolResultMessage && expectedSet.has(msg.toolCallId)) {
        const list = byCallId.get(msg.toolCallId) ?? [];
        list.push(msg);
        byCallId.set(msg.toolCallId, list);
      } else {
        others.push(msg);
      }
    }

    for (const id of callIds) {
      const list = byCallId.get(id);
      if (list) result.push(...list);
    }
    result.push(...others);
  }
  return result;
}

export class ToolCallService {
  readonly hooks: ToolCallHooks = {
    streamOutput: new HookSlot<ToolOutputChunk>(),
    execute: new HookSlot<ToolCallInput, Promise<ToolResultMessage>>(),
  };

  readonly #tools = shallowReactive<ToolDefinition[]>([]);
  readonly tools: readonly ToolDefinition[] = shallowReadonly(this.#tools);
  readonly #lifetimes = new WeakMap<ToolDefinition, AbortSignal>();
  readonly #releasableCallIds = shallowReactive<string[]>([]);
  readonly releasableCallIds: readonly string[] = shallowReadonly(this.#releasableCallIds);
  readonly #releaseControllers = new Map<string, AbortController>();

  useTool(tool: ToolDefinition): void {
    if (getCurrentScope()?.active !== true) {
      throw new Error("ToolCallService.useTool() must be called within an active EffectScope");
    }
    const name = tool.name;
    if (toRaw(this.#tools).some((registered) => registered.name === name)) {
      throw new Error(`tool '${name}' is already registered`);
    }
    const lifetime = new AbortController();
    onScopeDispose(() => {
      const index = toRaw(this.#tools).indexOf(tool);
      if (index >= 0) this.#tools.splice(index, 1);
      lifetime.abort(new Error(`Tool ${name} was unloaded`));
    });
    this.#lifetimes.set(tool, lifetime.signal);
    this.#tools.push(tool);
  }

  release(callId: string): boolean {
    const controller = this.#releaseControllers.get(callId);
    if (controller === undefined) return false;
    controller.abort(new Error("Released by user"));
    const index = toRaw(this.#releasableCallIds).indexOf(callId);
    if (index >= 0) this.#releasableCallIds.splice(index, 1);
    this.#releaseControllers.delete(callId);
    return true;
  }

  execute(
    calls: readonly ToolCallBlock[],
    options: { readonly abortSignal?: AbortSignal; readonly steerSignal?: AbortSignal } = {},
  ): Promise<readonly ToolResultMessage[]> {
    const abortSignal = options.abortSignal ?? AbortSignal.any([]);
    const steerSignal = options.steerSignal ?? AbortSignal.any([]);
    return Promise.all(
      calls.map(async (call) => {
        try {
          return await this.hooks.execute.run({ call, abortSignal, steerSignal }, (input) =>
            this.executeOne(input.call, input.abortSignal, input.steerSignal),
          );
        } catch (error) {
          return makeErrorResult(call, formatError(error));
        }
      }),
    );
  }

  protected async executeOne(
    call: ToolCallBlock,
    abortSignal: AbortSignal,
    steerSignal: AbortSignal,
  ): Promise<ToolResultMessage> {
    if (abortSignal.aborted) {
      return makeErrorResult(call, "Operation aborted");
    }
    if (steerSignal.aborted) {
      return makeErrorResult(call, "Tool call skipped due to user steer");
    }
    const tool = this.tools.find((candidate) => candidate.name === call.name);
    if (tool === undefined) {
      return makeErrorResult(call, `Tool ${call.name} not found`);
    }
    const lifetime = this.#lifetimes.get(tool);
    if (lifetime !== undefined) abortSignal = AbortSignal.any([abortSignal, lifetime]);
    let reporting = true;
    let releaseController: AbortController | undefined;
    let releaseSignal: AbortSignal | undefined;
    const acceptRelease = (): AbortSignal => {
      if (releaseSignal !== undefined) return releaseSignal;
      releaseController = new AbortController();
      releaseSignal = AbortSignal.any([steerSignal, releaseController.signal]);
      if (!reporting || abortSignal.aborted) return releaseSignal;
      this.#releaseControllers.set(call.id, releaseController);
      if (!toRaw(this.#releasableCallIds).includes(call.id)) {
        this.#releasableCallIds.push(call.id);
      }
      return releaseSignal;
    };
    const ctx: ToolExecutionContext = {
      callId: call.id,
      abortSignal,
      acceptRelease,
      reportOutput: (delta) => {
        if (reporting && !abortSignal.aborted) this.hooks.streamOutput.run({ callId: call.id, delta });
      },
    };
    try {
      const result = await tool.invoke(call, ctx);
      return ToolResultMessage.create({
        toolCallId: call.id,
        toolName: call.name,
        content: [...result],
        isError: false,
      });
    } catch (error) {
      return makeErrorResult(call, formatError(error));
    } finally {
      reporting = false;
      this.#releaseControllers.delete(call.id);
      const index = toRaw(this.#releasableCallIds).indexOf(call.id);
      if (index >= 0) this.#releasableCallIds.splice(index, 1);
    }
  }
}

export function useToolCall(): void {
  const toolCall = inject(ToolCallService);
  const context = inject(Context);
  const loop = inject(AgentLoop);

  context.hooks.batch.use((messages, next) => next(deduplicateToolMessages(messages)));

  loop.hooks.transformContext.use(async (_input, next) => {
    const payload = await next();
    const activeTools = new Map<string, ToolDeclaration>();
    const conversation: Message[] = [...payload.messages];
    for (const msg of payload.messages) {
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
        const added = AddToolMessage.create({
          tool,
          content: [TextBlock.create({ text: JSON.stringify(tool) })],
          meta: new MessageMeta().set(SupplementaryField, true),
        });
        context.pending.push(added);
        conversation.push(added);
      }
    }
    for (const name of activeTools.keys()) {
      if (!desiredMap.has(name)) {
        const removed = RemoveToolMessage.create({
          toolName: name,
          content: [],
          meta: new MessageMeta().set(SupplementaryField, true),
        });
        context.pending.push(removed);
        conversation.push(removed);
      }
    }
    const messages = reorderToolResults(conversation);
    return {
      ...payload,
      messages,
    };
  });

  loop.hooks.handleOutput.use(async ({ response, signal }, next) => {
    const calls = response.message.content.filter(
      (block): block is ToolCallBlock => block instanceof ToolCallBlock,
    );
    if (calls.length > 0) {
      const results = await toolCall.execute(calls, { abortSignal: signal });
      context.pending.push(...results);
    }
    await next();
  });
}

export function useToolCallCompaction(): void {
  const loop = inject(AgentLoop);
  const toolCall = inject(ToolCallService);
  let lastAnchorId: string | undefined;

  loop.hooks.transformContext.use(async (input, next) => {
    const payload = await next(input);
    const anchorId = payload.messages.find(
      (msg) => !(msg instanceof AddToolMessage) && !(msg instanceof RemoveToolMessage),
    )?.id;

    const prefixChanged = lastAnchorId !== undefined && anchorId !== lastAnchorId;
    lastAnchorId = anchorId;

    if (!prefixChanged) {
      return payload;
    }

    const registered = new Set(toolCall.tools.map((tool) => tool.name));
    return {
      ...payload,
      messages: compactToolMessages(payload.messages, registered),
    };
  });
}

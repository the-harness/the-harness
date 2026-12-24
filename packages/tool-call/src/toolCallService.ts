import { OrderedList } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import {
  AssistantMessage,
  TextBlock,
  ToolCallBlock,
  ToolResultMessage,
  FreeformToolDeclaration,
  FunctionToolDeclaration,
  type ContentBlock,
  type Message,
  type ToolCallId,
  type ToolDeclaration,
  type ToolGrammar,
} from "@harness/llm";
import { AddToolMessage, RemoveToolMessage } from "@harness/llm-tool-update";
import { SyncedValueHost } from "@harness/state-sync";
import { ExtensibleVariants, variant } from "@harness/variants";
import {
  getCurrentScope,
  onScopeDispose,
  shallowReactive,
  shallowReadonly,
  toRaw,
  watch,
} from "reactivity";
import { z, type ZodType } from "zod";

export { AddToolMessage, RemoveToolMessage };

export interface ToolOutputChunk {
  readonly callId: ToolCallId;
  readonly delta: string;
}

// Extensible through effect-scoped tool call hooks.
export interface ToolCallHooks {
  readonly streamOutput: HookSlot<ToolOutputChunk>;
  readonly execute: HookSlot<ToolCallInput, Promise<ToolResultMessage>>;
}

export abstract class ToolCallCaller extends ExtensibleVariants {} // Extensible variants: tool call callers

@variant("core:tool-call:caller:direct")
export class DirectToolCaller extends ToolCallCaller {}

@variant("core:tool-call:caller:nested")
export class NestedToolCaller extends ToolCallCaller {
  declare readonly parentCallId: ToolCallId;
}

export interface ToolCallInput {
  readonly call: ToolCallBlock;
  readonly abortSignal: AbortSignal;
  readonly steerSignal: AbortSignal;
  readonly caller: ToolCallCaller;
}

export interface ToolExecutionContext {
  readonly callId: ToolCallId;
  readonly caller: ToolCallCaller;
  readonly abortSignal: AbortSignal;
  readonly acceptRelease: () => AbortSignal;
  readonly reportOutput: (delta: string) => void;
  readonly invokeTool: (
    call: ToolCallBlock,
    options?: { readonly abortSignal?: AbortSignal; readonly caller?: ToolCallCaller },
  ) => Promise<ToolResultMessage>;
}

export type ToolOutput = Promise<readonly ContentBlock[]> | readonly ContentBlock[];

export abstract class ToolDefinition extends ExtensibleVariants {
  declare readonly name: string;

  abstract declaration(): ToolDeclaration;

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

export class ToolCallService {
  readonly hooks: ToolCallHooks = {
    streamOutput: new HookSlot(),
    execute: new HookSlot(),
  };

  private readonly _tools = new OrderedList<ToolDefinition>();
  get tools(): readonly ToolDefinition[] {
    return this._tools.values;
  }
  private readonly lifetimes = new WeakMap<ToolDefinition, AbortSignal>();
  private readonly _releasableCallIds = shallowReactive<ToolCallId[]>([]);
  readonly releasableCallIds: readonly ToolCallId[] = shallowReadonly(this._releasableCallIds);
  readonly releasableCallIdsHost = new SyncedValueHost<ToolCallId[]>([]);
  private readonly releaseControllers = new Map<ToolCallId, AbortController>();

  constructor() {
    watch(
      () => [...this._releasableCallIds],
      (ids) => {
        this.releasableCallIdsHost.value = ids;
      },
      { flush: "sync" },
    );
  }

  static deduplicateMessages(messages: readonly Message[]): Message[] {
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

  static reorderResults(messages: readonly Message[]): Message[] {
    const result: Message[] = [];
    for (let i = 0; i < messages.length; ) {
      const current = messages[i++]!;
      result.push(current);
      if (!(current instanceof AssistantMessage)) continue;

      const callIds = current.content
        .filter((b): b is ToolCallBlock => b instanceof ToolCallBlock)
        .map((b) => b.id);
      if (callIds.length === 0) continue;

      const expectedSet = new Set(callIds);
      const byCallId = new Map<ToolCallId, ToolResultMessage[]>();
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

  useTool(tool: ToolDefinition): void {
    if (getCurrentScope()?.active !== true) {
      throw new Error("ToolCallService.useTool() must be called within an active EffectScope");
    }
    const name = tool.name;
    if (this._tools.values.some((registered) => registered.name === name)) {
      throw new Error(`tool '${name}' is already registered`);
    }
    const lifetime = new AbortController();
    onScopeDispose(() => {
      lifetime.abort(new Error(`Tool ${name} was unloaded`));
    });
    this.lifetimes.set(tool, lifetime.signal);
    this._tools.add(tool);
  }

  getToolSignal(tool: ToolDefinition): AbortSignal {
    const signal = this.lifetimes.get(tool);
    if (!signal) throw new Error(`Tool '${tool.name}' was never registered`);
    return signal;
  }

  release(callId: ToolCallId): boolean {
    const controller = this.releaseControllers.get(callId);
    if (controller === undefined) return false;
    controller.abort(new Error("Released by user"));
    const index = toRaw(this._releasableCallIds).indexOf(callId);
    if (index >= 0) this._releasableCallIds.splice(index, 1);
    this.releaseControllers.delete(callId);
    return true;
  }

  reportOutput(callId: ToolCallId, delta: string): void {
    this.hooks.streamOutput.run({ callId, delta });
  }

  execute(
    calls: readonly ToolCallBlock[],
    options: {
      readonly abortSignal?: AbortSignal;
      readonly steerSignal?: AbortSignal;
      readonly caller?: ToolCallCaller;
    } = {},
  ): Promise<readonly ToolResultMessage[]> {
    return Promise.all(
      calls.map((call) =>
        this.runExecution(call, options, (input) =>
          this.executeOne(input.call, input.abortSignal, input.steerSignal, input.caller),
        ),
      ),
    );
  }

  executeTool(
    tool: ToolDefinition,
    call: ToolCallBlock,
    options: {
      readonly abortSignal?: AbortSignal;
      readonly steerSignal?: AbortSignal;
      readonly caller?: ToolCallCaller;
    } = {},
  ): Promise<ToolResultMessage> {
    return this.runExecution(call, options, (input) => {
      if (input.abortSignal.aborted) {
        return Promise.resolve(makeErrorResult(input.call, "Operation aborted"));
      }
      if (input.steerSignal.aborted) {
        return Promise.resolve(makeErrorResult(input.call, "Tool call skipped due to user steer"));
      }
      return this.invokeTool(tool, input.call, input.abortSignal, input.steerSignal, input.caller);
    });
  }

  private async runExecution(
    call: ToolCallBlock,
    options: {
      readonly abortSignal?: AbortSignal;
      readonly steerSignal?: AbortSignal;
      readonly caller?: ToolCallCaller;
    },
    terminal: (input: ToolCallInput) => Promise<ToolResultMessage>,
  ): Promise<ToolResultMessage> {
    const abortSignal = options.abortSignal ?? AbortSignal.any([]);
    const steerSignal = options.steerSignal ?? AbortSignal.any([]);
    const caller = options.caller ?? DirectToolCaller.create();
    try {
      return await this.hooks.execute.run({ call, abortSignal, steerSignal, caller }, terminal);
    } catch (error) {
      return makeErrorResult(call, formatError(error));
    }
  }

  protected async executeOne(
    call: ToolCallBlock,
    abortSignal: AbortSignal,
    steerSignal: AbortSignal,
    caller: ToolCallCaller,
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
    return this.invokeTool(tool, call, abortSignal, steerSignal, caller);
  }

  private async invokeTool(
    tool: ToolDefinition,
    call: ToolCallBlock,
    abortSignal: AbortSignal,
    steerSignal: AbortSignal,
    caller: ToolCallCaller,
  ): Promise<ToolResultMessage> {
    const lifetime = this.lifetimes.get(tool);
    if (lifetime) {
      abortSignal = AbortSignal.any([abortSignal, lifetime]);
    }
    let reporting = true;
    let releaseController: AbortController | undefined;
    let releaseSignal: AbortSignal | undefined;
    const acceptRelease = (): AbortSignal => {
      if (releaseSignal !== undefined) return releaseSignal;
      releaseController = new AbortController();
      releaseSignal = AbortSignal.any([steerSignal, releaseController.signal]);
      if (!reporting || abortSignal.aborted) return releaseSignal;
      this.releaseControllers.set(call.id, releaseController);
      if (!toRaw(this._releasableCallIds).includes(call.id)) {
        this._releasableCallIds.push(call.id);
      }
      return releaseSignal;
    };
    const ctx: ToolExecutionContext = {
      callId: call.id,
      caller,
      abortSignal,
      acceptRelease,
      reportOutput: (delta) => {
        if (reporting && !abortSignal.aborted) this.reportOutput(call.id, delta);
      },
      invokeTool: async (childCall, options) => {
        const [result] = await this.execute([childCall], {
          abortSignal: options?.abortSignal ?? abortSignal,
          steerSignal,
          caller: options?.caller ?? NestedToolCaller.create({ parentCallId: call.id }),
        });
        return result!;
      },
    };
    const invokePromise = tool.invoke(call, ctx);
    let onAbort: (() => void) | undefined;
    try {
      const result = await Promise.race([
        invokePromise,
        new Promise<never>((_, reject) => {
          if (abortSignal.aborted) {
            reject(new Error("Operation aborted"));
            return;
          }
          onAbort = () => reject(new Error("Operation aborted"));
          abortSignal.addEventListener("abort", onAbort, { once: true });
        }),
      ]);
      return ToolResultMessage.create({
        toolCallId: call.id,
        toolName: call.name,
        content: [...result],
        isError: false,
      });
    } catch (error) {
      return makeErrorResult(call, formatError(error));
    } finally {
      if (onAbort) abortSignal.removeEventListener("abort", onAbort);
      reporting = false;
      this.releaseControllers.delete(call.id);
      const index = toRaw(this._releasableCallIds).indexOf(call.id);
      if (index >= 0) this._releasableCallIds.splice(index, 1);
      void invokePromise.catch(() => {});
    }
  }
}

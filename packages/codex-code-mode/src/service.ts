import { randomUUID } from "node:crypto";
import { AgentLoop, SupplementaryField } from "@harness/agent-loop";
import {
  CodexQuickJsRuntimeService,
  type CodexQuickJsCellResult,
  type CodexQuickJsToolMetadata,
} from "@harness/codex-quickjs-runtime";
import { Context } from "@harness/context";
import { inject, optionalInject } from "@harness/di";
import {
  AudioBlock,
  ImageBlock,
  MessageMeta,
  TextBlock,
  ToolCallBlock,
  ToolResultMessage,
  type ContentBlock,
} from "@harness/llm";
import { ModelAsyncToolsField } from "@harness/model";
import { ModelSelectionService } from "@harness/model-selection";
import {
  FreeformToolDefinition,
  NestedToolCaller,
  ToolCallService,
  type ToolDefinition,
  type ToolExecutionContext,
} from "@harness/tool-call";
import { variant } from "@harness/variants";
import {
  CODE_MODE_EXEC_TOOL_NAME,
  CODE_MODE_WAIT_TOOL_NAME,
  DEFAULT_EXEC_YIELD_TIME_MS,
  DEFAULT_MAX_OUTPUT_TOKENS,
  DEFAULT_WAIT_YIELD_TIME_MS,
  parseExecSource,
} from "./pragma.ts";
import { normalizeJsToolName, renderToolSignature } from "./schema.ts";
import {
  searchToolsBm25,
  TOOL_SEARCH_DEFAULT_LIMIT,
  TOOL_SEARCH_TOOL_NAME,
} from "./search.ts";

@variant("core:codex-code-mode:caller")
export class CodexCodeModeToolCaller extends NestedToolCaller {
  declare readonly cellId?: string;
}

export type CodexCodeModeToolMode = "code-mode" | "code-mode-only";

export interface CodexCodeModeOptions {
  readonly mode?: CodexCodeModeToolMode;
  readonly defaultExecYieldTimeMs?: number;
  readonly defaultWaitYieldTimeMs?: number;
  readonly defaultMaxOutputTokens?: number;
  readonly excludedTools?: readonly string[];
  readonly directOnlyTools?: readonly string[];
  readonly toolSearch?: boolean;
  readonly isDeferredTool?: (tool: ToolDefinition) => boolean;
}

const MAX_MIXED_MODE_DECLARATION_BYTES = 64_000;
const OMITTED_EXEC_TOOLS_GUIDANCE =
  "Check `ALL_TOOLS` or call `tools.tool_search({ query })` for the signatures and instructions of tools omitted here.";

function truncateText(text: string, maxTokens: number): string {
  const maxChars = Math.max(0, Math.floor(maxTokens * 4));
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n... [truncated to ${maxTokens} tokens]`;
}

function serializeNestedToolArgs(def: ToolDefinition, args: unknown): string {
  if (def instanceof FreeformToolDefinition) {
    if (typeof args !== "string") {
      throw new Error(`Tool '${def.name}' expects a string input`);
    }
    return args;
  }
  if (args === undefined) return "{}";
  if (typeof args !== "object" || args === null || Array.isArray(args)) {
    throw new Error(`Tool '${def.name}' expects a JSON object for arguments`);
  }
  return JSON.stringify(args);
}

function toJsToolResult(blocks: readonly ContentBlock[]): unknown {
  if (blocks.length === 1 && blocks[0] instanceof TextBlock) {
    const text = blocks[0].text;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
  return {
    content: blocks.map((block) => {
      if (block instanceof TextBlock) return { type: "text", text: block.text };
      if (block instanceof ImageBlock) {
        return { type: "image", data: block.data, mimeType: block.mimeType, detail: block.detail };
      }
      if (block instanceof AudioBlock) {
        return { type: "audio", data: block.data, mimeType: block.mimeType };
      }
      return { type: "text", text: JSON.stringify(block) };
    }),
  };
}

function formatStatusHeader(result: CodexQuickJsCellResult, wallTimeMs: number): string {
  const seconds = (Math.round((wallTimeMs / 1000) * 10) / 10).toFixed(1);
  const statusLine =
    result.status === "running"
      ? `Script running with cell ID ${result.cellId}`
      : result.status === "completed"
        ? "Script completed"
        : result.status === "terminated"
          ? "Script terminated"
          : "Script failed";
  return `${statusLine}\nWall time ${seconds} seconds\nOutput:\n`;
}

function formatCellResult(
  result: CodexQuickJsCellResult,
  maxOutputTokens: number,
  wallTimeMs: number,
): readonly ContentBlock[] {
  const blocks: ContentBlock[] = [
    TextBlock.create({ text: formatStatusHeader(result, wallTimeMs) }),
  ];
  for (const item of result.outputs) {
    if (item.type === "text") {
      blocks.push(TextBlock.create({ text: truncateText(item.text, maxOutputTokens) }));
    } else if (item.type === "image") {
      blocks.push(
        ImageBlock.create({
          data: item.data,
          mimeType: item.mimeType,
          ...(item.detail !== undefined ? { detail: item.detail } : {}),
        }),
      );
    } else if (item.type === "audio") {
      blocks.push(AudioBlock.create({ data: item.data, mimeType: item.mimeType }));
    }
  }
  if (result.status === "failed" && result.error !== undefined) {
    blocks.push(
      TextBlock.create({ text: `Script error:\n${truncateText(result.error, maxOutputTokens)}` }),
    );
  } else if (result.status === "terminated" && result.error !== undefined) {
    blocks.push(
      TextBlock.create({
        text: `Script terminated: ${truncateText(result.error, maxOutputTokens)}`,
      }),
    );
  }
  return blocks;
}

export class CodexCodeModeService {
  readonly options: CodexCodeModeOptions;

  private readonly runtime = inject(CodexQuickJsRuntimeService);
  private readonly toolCall = inject(ToolCallService);
  private readonly context = inject(Context);
  private readonly loop = inject(AgentLoop);
  private readonly modelSelection = optionalInject(ModelSelectionService);
  private readonly activeParentCallIdByExec = new Map<string, string>();
  private readonly discoveredTools = new Set<string>();
  private latestObservedCallId: string | undefined;

  constructor(options: CodexCodeModeOptions = {}) {
    this.options = options;
  }

  isDeferredTool(tool: ToolDefinition): boolean {
    if (
      tool.name === CODE_MODE_EXEC_TOOL_NAME ||
      tool.name === CODE_MODE_WAIT_TOOL_NAME ||
      tool.name === TOOL_SEARCH_TOOL_NAME ||
      this.options.directOnlyTools?.includes(tool.name)
    ) {
      return false;
    }
    return Boolean(this.options.isDeferredTool?.(tool));
  }

  isDeferredToolName(name: string): boolean {
    const tool = this.toolCall.tools.find((candidate) => candidate.name === name);
    return tool ? this.isDeferredTool(tool) : false;
  }

  isDiscovered(name: string): boolean {
    return this.discoveredTools.has(name);
  }

  private collectNestedTools(): ReadonlyMap<string, ToolDefinition> {
    const excluded = new Set([
      CODE_MODE_EXEC_TOOL_NAME,
      CODE_MODE_WAIT_TOOL_NAME,
      ...(this.options.excludedTools ?? []),
      ...(this.options.directOnlyTools ?? []),
    ]);
    const map = new Map<string, ToolDefinition>();
    const entries: [string, ToolDefinition][] = [];
    for (const tool of this.toolCall.tools) {
      if (excluded.has(tool.name)) continue;
      entries.push([normalizeJsToolName(tool.name), tool]);
    }
    entries.sort(([a], [b]) => a.localeCompare(b));
    for (const [jsName, tool] of entries) {
      if (!map.has(jsName)) map.set(jsName, tool);
    }
    return map;
  }

  renderExecDescription(): string {
    const nested = this.collectNestedTools();
    const isMixedMode = this.options.mode !== "code-mode-only";
    const preamble = [
      'type TextContent = { type: "text"; text: string };',
      'type ImageContent = { type: "image"; data: string; mimeType: string };',
      'type AudioContent = { type: "audio"; data: string; mimeType: string };',
    ].join("\n");
    let remainingBytes = isMixedMode
      ? Math.max(
          0,
          MAX_MIXED_MODE_DECLARATION_BYTES -
            Buffer.byteLength(OMITTED_EXEC_TOOLS_GUIDANCE, "utf8") -
            Buffer.byteLength(preamble, "utf8") -
            4,
        )
      : Number.POSITIVE_INFINITY;
    const includedSignatures: string[] = [];
    let omittedTools = false;
    for (const tool of nested.values()) {
      if (this.isDeferredTool(tool)) {
        omittedTools = true;
        continue;
      }
      const sig = renderToolSignature(tool.declaration());
      const cost = Buffer.byteLength(sig, "utf8") + 1;
      if (isMixedMode && cost > remainingBytes) {
        omittedTools = true;
        continue;
      }
      if (isMixedMode) remainingBytes -= cost;
      includedSignatures.push(sig);
    }
    const signatures = includedSignatures.join("\n");
    const defaultYield = this.options.defaultExecYieldTimeMs ?? DEFAULT_EXEC_YIELD_TIME_MS;
    const defaultMaxTokens = this.options.defaultMaxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
    return [
      "Run JavaScript code to orchestrate/compose tool calls",
      "- Evaluates the provided JavaScript code in a fresh QuickJS isolate as an async ES module (top-level `await` supported).",
      "- All nested tools are available on the global `tools` object, for example `await tools.exec_command(...)`. Tool names are exposed as normalized JavaScript identifiers.",
      "- Nested tools take a string or an object. Each tool's signature shows its argument and return types.",
      "- Runs raw JavaScript -- no Node, no file system, no network access, no console, no `import`.",
      "- Accepts raw JavaScript source text, not JSON, quoted strings, or markdown code fences.",
      '- You may optionally start the tool input with a first-line pragma like `// @exec: {"yield_time_ms": 10000, "max_output_tokens": 1000}`.',
      `- \`yield_time_ms\` asks \`exec\` to yield early if the script is still running. Defaults to ${defaultYield} ms.`,
      `- \`max_output_tokens\` sets the token budget for direct \`exec\` results. Defaults to ${defaultMaxTokens} tokens.`,
      "- When the JS code is fully evaluated, the isolate's lifetime ends and unawaited promises are silently discarded.",
      "- Global helpers:",
      "- `exit()`: Immediately ends the current script successfully (like an early return from the top level).",
      "- `text(value: string | number | boolean | undefined | null)`: Appends a text item. Non-string values are stringified with `JSON.stringify(...)` when possible.",
      '- `image(imageUrlOrItem: string | { image_url: string; detail?: "auto" | "low" | "high" | "original" } | ImageContent)`: Appends an image item. `image_url` should be a base64-encoded `data:` URL. To forward an MCP tool image, pass an individual `ImageContent` block from `result.content`, for example `image(result.content[0])`.',
      "- `audio(audioUrlOrItem: string | { audio_url: string } | AudioContent)`: Appends an audio item. `audio_url` should be a base64-encoded `data:` URL.",
      "- `content(value)`: Appends one or an iterable of text/image/audio items.",
      "- `generatedImage(result: { image_url: string; output_hint?: string })`: Appends an image-generation result and its optional output hint.",
      "- `store(key: string, value: any)`: stores a serializable value under a string key for later `exec` calls in the same session.",
      "- `load(key: string)`: returns the stored value for a string key, or `undefined` if it is missing.",
      "- `notify(value: string | number | boolean | undefined | null)`: immediately injects an extra tool output for the current `exec` call while running.",
      "- `yield_control()`: yields the accumulated output to the model immediately while the script keeps running.",
      "- `setTimeout(callback: () => void, delayMs?: number)` / `clearTimeout(timeoutId?: number)`: schedules or cancels a timer. Pending timeouts do not keep `exec` alive by themselves; await an explicit promise if you need to wait for one.",
      "- `as_settled(promises)` / `stream_settled(promises, emit)`: runtime promise combinators.",
      "- `ALL_TOOLS`: metadata for the enabled nested tools as `{ name, description, signature }` entries.",
      ...(signatures.length > 0 ? ["", "```ts", preamble, signatures, "```"] : []),
      ...(omittedTools ? ["", OMITTED_EXEC_TOOLS_GUIDANCE] : []),
    ].join("\n");
  }

  async toolSearch(
    input: { readonly query: string; readonly limit?: number },
    ctx: ToolExecutionContext,
  ): Promise<readonly ContentBlock[]> {
    const query = input.query.trim();
    if (!query) {
      throw new Error("query must not be empty");
    }
    const limit = input.limit ?? TOOL_SEARCH_DEFAULT_LIMIT;
    if (limit <= 0) {
      throw new Error("limit must be greater than zero");
    }

    if (ctx.caller instanceof NestedToolCaller) {
      const nested = this.collectNestedTools();
      const entries = [...nested.entries()]
        .filter(([, tool]) => tool.name !== TOOL_SEARCH_TOOL_NAME)
        .map(([jsName, tool]) => ({
          name: tool.name,
          declaration: tool.declaration(),
          value: { jsName, tool },
        }));
      const matched = searchToolsBm25(entries, query, limit);
      const tools = matched.map(({ declaration, value }) => ({
        name: value.jsName,
        description: [renderToolSignature(declaration), declaration.description]
          .filter(Boolean)
          .join("\n"),
      }));
      return [TextBlock.create({ text: JSON.stringify({ tools }) })];
    }

    const deferredEntries = this.toolCall.tools
      .filter((tool) => this.isDeferredTool(tool))
      .map((tool) => ({
        name: tool.name,
        declaration: tool.declaration(),
        value: tool,
      }));
    const matched = searchToolsBm25(deferredEntries, query, limit);
    for (const entry of matched) {
      this.discoveredTools.add(entry.name);
    }
    const tools = matched.map(({ declaration }) => ({
      name: declaration.name,
      description: declaration.description,
    }));
    return [TextBlock.create({ text: JSON.stringify({ tools }) })];
  }

  async exec(rawInput: string, ctx: ToolExecutionContext): Promise<readonly ContentBlock[]> {
    const startedAt = Date.now();
    const releaseSignal = ctx.acceptRelease();
    const parsed = parseExecSource(rawInput);
    const nested = this.collectNestedTools();
    const tools: CodexQuickJsToolMetadata[] = [...nested.entries()].map(([jsName, def]) => {
      const decl = def.declaration();
      return {
        name: jsName,
        description: decl.description,
        signature: renderToolSignature(decl),
      };
    });

    const yieldTimeMs = parsed.yieldTimeMs ?? this.options.defaultExecYieldTimeMs ?? DEFAULT_EXEC_YIELD_TIME_MS;
    const maxOutputTokens =
      parsed.maxOutputTokens ?? this.options.defaultMaxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;

    const execCallId = ctx.callId;
    this.activeParentCallIdByExec.set(execCallId, execCallId);
    const result = await this.runtime.execute({
      code: parsed.code,
      tools,
      yieldTimeMs,
      signal: ctx.abortSignal,
      observeSignal: releaseSignal,
      onNotify: (text) => {
        if (!this.loop.isRunning.value) return;
        const supportsAsyncTools = this.modelSelection?.model?.get(ModelAsyncToolsField) === true;
        if (!supportsAsyncTools) return;
        this.context.pending.messages.push(
          ToolResultMessage.create({
            toolCallId: ctx.callId,
            toolName: CODE_MODE_EXEC_TOOL_NAME,
            content: [TextBlock.create({ text: truncateText(text, maxOutputTokens) })],
            isError: false,
            pending: true,
            meta: new MessageMeta().set(SupplementaryField, true),
          }),
        );
      },
      onToolCall: async (jsName, args, signal) => {
        const def = nested.get(jsName);
        if (!def) throw new Error(`Unknown nested tool '${jsName}'`);
        const rawArgs = serializeNestedToolArgs(def, args);
        const parentCallId = this.activeParentCallIdByExec.get(execCallId) ?? execCallId;
        const toolResult = await ctx.invokeTool(
          ToolCallBlock.create({
            id: `cm_${randomUUID()}`,
            name: def.name,
            arguments: rawArgs,
          }),
          {
            abortSignal: signal,
            caller: CodexCodeModeToolCaller.create({ parentCallId }),
          },
        );
        const value = toJsToolResult(toolResult.content);
        if (toolResult.isError) {
          throw new Error(typeof value === "string" ? value : JSON.stringify(value));
        }
        return value;
      },
    });
    if (result.status !== "running") {
      this.activeParentCallIdByExec.delete(execCallId);
    } else {
      this.latestObservedCallId = execCallId;
    }

    const blocks = formatCellResult(result, maxOutputTokens, Date.now() - startedAt);
    for (const block of blocks) {
      if (block instanceof TextBlock) ctx.reportOutput(block.text);
    }
    return blocks;
  }

  async wait(
    input: {
      readonly cell_id: string;
      readonly yield_time_ms?: number;
      readonly max_tokens?: number;
      readonly terminate?: boolean;
    },
    ctx: ToolExecutionContext,
  ): Promise<readonly ContentBlock[]> {
    const startedAt = Date.now();
    const releaseSignal = ctx.acceptRelease();
    const yieldTimeMs =
      input.yield_time_ms ?? this.options.defaultWaitYieldTimeMs ?? DEFAULT_WAIT_YIELD_TIME_MS;
    const maxTokens =
      input.max_tokens ?? this.options.defaultMaxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
    if (this.latestObservedCallId !== undefined) {
      this.activeParentCallIdByExec.set(this.latestObservedCallId, ctx.callId);
    }
    const result = await this.runtime.wait(input.cell_id, {
      yieldTimeMs,
      terminate: input.terminate,
      signal: AbortSignal.any([ctx.abortSignal, releaseSignal]),
    });
    if (result.status !== "running" && this.latestObservedCallId !== undefined) {
      this.activeParentCallIdByExec.delete(this.latestObservedCallId);
      this.latestObservedCallId = undefined;
    }
    const blocks = formatCellResult(result, maxTokens, Date.now() - startedAt);
    for (const block of blocks) {
      if (block instanceof TextBlock) ctx.reportOutput(block.text);
    }
    return blocks;
  }
}

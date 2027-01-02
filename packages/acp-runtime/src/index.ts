import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { Readable, Writable } from "node:stream";
import {
  client as createAcpClient,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  type AvailableCommand,
  type ClientConnection,
  type ContentBlock as AcpContentBlock,
  type McpCapabilities,
  type McpServer,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionNotification,
  type ToolCallContent,
} from "@agentclientprotocol/sdk";
import { brand } from "@harness/brand";
import { optionalInject } from "@harness/di";
import {
  AbortedErrorInfo,
  AssistantMessage,
  DeveloperMessage,
  extractText,
  ImageBlock,
  InputTokensField,
  LlmUsage,
  MaxTokensErrorInfo,
  OutputTokensField,
  CacheReadTokensField,
  CacheWriteTokensField,
  StreamFinishChunk,
  StreamStartChunk,
  TextBlock,
  TextDeltaChunk,
  TextEndChunk,
  TextStartChunk,
  ThinkingBlock,
  ThinkingDeltaChunk,
  ThinkingEndChunk,
  ThinkingStartChunk,
  ToolCallBlock,
  ToolCallEndChunk,
  ToolCallStartChunk,
  ToolResultMessage,
  UserMessage,
  type ContentBlock,
  type LlmChunk,
  type LlmErrorInfo,
  type LlmRequest,
  type LlmResponse,
  type LlmStream,
  type ToolCallId,
} from "@harness/llm";
import type { AgentPresetId } from "@harness/agent-preset/types";
import type { ModelId } from "@harness/model";
import type { SessionId } from "@harness/session-manager/types";
import { SessionStorageHost } from "@harness/session-storage";
import { BuiltinSlashCommand, SlashCommandRegistry } from "@harness/slash-commands";
import { ToolCallService } from "@harness/tool-call";
import {
  ApprovalInteraction,
  SessionInteractionService,
  type UserInputResponse,
} from "@harness/user-interaction";
import { z } from "zod";
import { readAcpTextFile, writeAcpTextFile } from "./fs.ts";
import { AcpClientTerminals } from "@harness/acp-terminals";

/**
 * Filter ACP `mcpServers` entries against the agent's advertised `McpCapabilities`.
 */
export function filterMcpServersByCapabilities(
  servers: readonly McpServer[],
  capabilities?: McpCapabilities,
): McpServer[] {
  return servers.filter((server) => {
    if ("type" in server) {
      if (server.type === "http") return capabilities?.http === true;
      if (server.type === "sse") return capabilities?.sse === true;
    }
    return true;
  });
}

export const ACP_SESSION_ID_META_KEY = "core:acp-coding-agent:session-id";
const MAX_STDERR_CHARS = 4096;

export interface AcpModelInfo {
  readonly id: ModelId;
  readonly name: string;
  readonly description?: string;
  readonly reasoning?: readonly string[];
  readonly defaultReasoning?: string;
}

export interface AcpModeInfo {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
}

export interface AcpSessionCapabilities {
  readonly models: readonly AcpModelInfo[];
  readonly currentModelId?: ModelId;
  readonly modes: readonly AcpModeInfo[];
  readonly currentModeId?: string;
  readonly contextWindow?: number;
}

export interface AcpRuntimeOptions {
  readonly presetId: AgentPresetId;
  readonly sessionId: SessionId;
  readonly command: string;
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly cwd: string;
  readonly permissionMode: "ask" | "auto";
  readonly getModelId?: () => ModelId | undefined;
  readonly getReasoning?: () => string | boolean | undefined;
  readonly getModeId?: () => string | undefined;
  readonly getMcpServers?: (
    capabilities?: McpCapabilities,
  ) => readonly McpServer[] | Promise<readonly McpServer[]>;
  readonly onCapabilities?: (caps: AcpSessionCapabilities) => void;
  readonly onTitle?: (title: string) => void;
}

interface TrackedToolCall {
  readonly id: ToolCallId;
  name: string;
  arguments: string;
  hasInput: boolean;
  outputText: string;
  emittedOutput: string;
  isError: boolean;
  completed: boolean;
}

interface ActiveTurn {
  readonly blocks: ContentBlock[];
  readonly toolCalls: Map<ToolCallId, TrackedToolCall>;
  readonly toolOrder: ToolCallId[];
  readonly signal?: AbortSignal;
  usage?: LlmUsage;
  pushChunk: (chunk: LlmChunk) => void;
}

export class AcpSessionRuntime {
  private readonly storageHost = optionalInject(SessionStorageHost);
  private readonly interaction = optionalInject(SessionInteractionService);
  private readonly toolCall = optionalInject(ToolCallService);
  private readonly slashCommands = optionalInject(SlashCommandRegistry);
  private readonly terminals: AcpClientTerminals;
  readonly cwd: string;
  private child: ChildProcessWithoutNullStreams | undefined;
  private connection: ClientConnection | undefined;
  private acpSessionId: string | undefined;
  private connectPromise: Promise<void> | undefined;
  private activeTurn: ActiveTurn | undefined;
  private lastTurnToolCalls: ReadonlyMap<string, TrackedToolCall> | undefined;
  private replayingLoad = false;
  private stderrTail = "";
  private availableCommands: readonly AvailableCommand[] = [];
  private currentModelId: ModelId | undefined;
  private modelConfigId: string | undefined;
  private availableModelIds = new Set<ModelId>();
  private currentThoughtLevel: string | undefined;
  private thoughtConfigId: string | undefined;
  private availableThoughtLevels = new Set<string>();
  private currentModeId: string | undefined;
  private modeConfigId: string | undefined;
  private availableModeIds = new Set<string>();
  private contextWindow: number | undefined;
  private needsHistorySeed = false;
  private disposed = false;

  constructor(private readonly options: AcpRuntimeOptions) {
    this.cwd = options.cwd;
    this.terminals = new AcpClientTerminals(options.cwd);

    if (this.slashCommands) {
      this.slashCommands.hooks.collect.use((_, next) => [
        ...this.availableCommands.map((cmd) =>
          BuiltinSlashCommand.create({
            name: cmd.name,
            description: cmd.description,
            requiresArgs: Boolean(cmd.input?.hint),
            argumentHint: cmd.input?.hint,
            execute: () => {},
          }),
        ),
        ...next(),
      ]);
    }
  }

  streamPrompt(request: LlmRequest): LlmStream {
    const queue: LlmChunk[] = [];
    let waiter: (() => void) | undefined;
    let finished = false;
    let resolveResult!: (value: LlmResponse) => void;
    let rejectResult!: (reason: unknown) => void;

    const resultPromise = new Promise<LlmResponse>((resolve, reject) => {
      resolveResult = resolve;
      rejectResult = reject;
    });

    const wake = () => {
      waiter?.();
      waiter = undefined;
    };

    const pushChunk = (chunk: LlmChunk) => {
      if (finished) return;
      queue.push(chunk);
      wake();
    };

    const run = async () => {
      const turn: ActiveTurn = {
        blocks: [],
        toolCalls: new Map(),
        toolOrder: [],
        signal: request.signal,
        pushChunk,
      };
      this.activeTurn = turn;

      const onAbort = () => {
        if (this.connection && this.acpSessionId) {
          void this.connection.agent.notify(methods.agent.session.cancel, {
            sessionId: this.acpSessionId,
          });
        }
      };
      request.signal?.addEventListener("abort", onAbort, { once: true });

      try {
        await this.ensureSession();
        request.signal?.throwIfAborted();

        const desiredModelId = this.options.getModelId?.();
        if (
          desiredModelId &&
          desiredModelId !== this.currentModelId &&
          this.availableModelIds.has(desiredModelId)
        ) {
          if (this.modelConfigId) {
            await this.connection!.agent.request(methods.agent.session.setConfigOption, {
              sessionId: this.acpSessionId!,
              configId: this.modelConfigId,
              value: desiredModelId,
            });
          } else {
            await this.connection!.agent.request(methods.agent.session.setModel, {
              sessionId: this.acpSessionId!,
              modelId: desiredModelId,
            });
          }
          this.currentModelId = desiredModelId;
        }

        const desiredReasoning = this.options.getReasoning?.();
        if (
          typeof desiredReasoning === "string" &&
          this.thoughtConfigId &&
          desiredReasoning !== this.currentThoughtLevel &&
          this.availableThoughtLevels.has(desiredReasoning)
        ) {
          await this.connection!.agent.request(methods.agent.session.setConfigOption, {
            sessionId: this.acpSessionId!,
            configId: this.thoughtConfigId,
            value: desiredReasoning,
          });
          this.currentThoughtLevel = desiredReasoning;
        }

        const desiredModeId = this.options.getModeId?.();
        if (
          desiredModeId &&
          desiredModeId !== this.currentModeId &&
          this.availableModeIds.has(desiredModeId)
        ) {
          if (this.modeConfigId) {
            await this.connection!.agent.request(methods.agent.session.setConfigOption, {
              sessionId: this.acpSessionId!,
              configId: this.modeConfigId,
              value: desiredModeId,
            });
          } else {
            await this.connection!.agent.request(methods.agent.session.setMode, {
              sessionId: this.acpSessionId!,
              modeId: desiredModeId,
            });
          }
          this.currentModeId = desiredModeId;
        }

        const promptBlocks = extractPromptBlocks(request.messages, this.needsHistorySeed);
        if (promptBlocks.length === 0) {
          throw new Error("No user prompt content to send to ACP agent.");
        }
        this.needsHistorySeed = false;

        const promptResult = await this.connection!.agent.request(methods.agent.session.prompt, {
          sessionId: this.acpSessionId!,
          prompt: promptBlocks,
        });

        endLastBlock(turn);
        const message = AssistantMessage.create({
          provider: "acp",
          model: this.currentModelId ?? this.options.presetId,
          content: turn.blocks,
        });
        const error = mapStopReason(promptResult.stopReason, request.signal?.aborted);
        const usage = mergeUsage(promptResult.usage, turn.usage);
        const response: LlmResponse = {
          message,
          error,
          usage,
        };
        this.lastTurnToolCalls = turn.toolCalls;
        pushChunk(StreamFinishChunk.create({ response }));
        finished = true;
        wake();
        resolveResult(response);
      } catch (error) {
        finished = true;
        wake();
        if (request.signal?.aborted) {
          const message = AssistantMessage.create({
            provider: "acp",
            model: this.options.presetId,
            content: turn.blocks,
          });
          resolveResult({ message, error: AbortedErrorInfo.create({}) });
        } else {
          rejectResult(error);
        }
      } finally {
        request.signal?.removeEventListener("abort", onAbort);
        if (this.activeTurn === turn) {
          this.activeTurn = undefined;
        }
      }
    };

    void run();

    return {
      result: () => resultPromise,
      async *[Symbol.asyncIterator]() {
        yield StreamStartChunk.create();
        let index = 0;
        while (true) {
          while (index < queue.length) {
            yield queue[index++]!;
          }
          if (finished) return;
          await new Promise<void>((resolve) => {
            waiter = resolve;
          });
        }
      },
    };
  }

  collectToolResults(message: AssistantMessage, triggersStep = true): ToolResultMessage[] {
    const toolCalls = this.activeTurn?.toolCalls ?? this.lastTurnToolCalls;
    this.lastTurnToolCalls = undefined;
    const results: ToolResultMessage[] = [];
    for (const block of message.content) {
      if (!(block instanceof ToolCallBlock)) continue;
      const tracked = toolCalls?.get(block.id);
      const text = tracked?.outputText ?? "";
      results.push(
        ToolResultMessage.create({
          toolCallId: block.id,
          toolName: block.name,
          isError: tracked?.isError ?? false,
          content: [TextBlock.create({ text })],
          triggersStep,
        }),
      );
    }
    return results;
  }

  dispose(): void {
    this.disposed = true;
    this.terminals.dispose();
    this.connection?.close();
    this.connection = undefined;
    if (this.child && !this.child.killed) {
      this.child.kill("SIGTERM");
    }
    this.child = undefined;
    this.acpSessionId = undefined;
    this.connectPromise = undefined;
  }

  private async ensureSession(): Promise<void> {
    if (this.connection && this.acpSessionId) return;
    if (!this.connectPromise) {
      this.connectPromise = this.connect().catch((error) => {
        this.connectPromise = undefined;
        throw error;
      });
    }
    await this.connectPromise;
  }

  private async connect(): Promise<void> {
    if (this.disposed) throw new Error("ACP session runtime is disposed.");

    const env: NodeJS.ProcessEnv = { ...process.env, ...this.options.env };
    const child = spawn(this.options.command, [...this.options.args], {
      cwd: this.options.cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;
    this.stderrTail = "";

    child.stderr.on("data", (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString("utf8")).slice(-MAX_STDERR_CHARS);
    });

    const exitError = new Promise<never>((_, reject) => {
      child.once("error", (err) => reject(err));
      child.once("exit", (code, signal) => {
        const detail = this.stderrTail.trim();
        const reason = signal ? `signal ${signal}` : `code ${code ?? "unknown"}`;
        reject(
          new Error(
            detail
              ? `ACP process exited (${reason}): ${detail}`
              : `ACP process exited (${reason}).`,
          ),
        );
      });
    });

    const stream = ndJsonStream(
      Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
      Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
    );

    const connection = createAcpClient({ name: "harness" })
      .onRequest(methods.client.fs.readTextFile, ({ params }) =>
        readAcpTextFile(params, this.options.cwd),
      )
      .onRequest(methods.client.fs.writeTextFile, ({ params }) =>
        writeAcpTextFile(params, this.options.cwd),
      )
      .onRequest(methods.client.terminal.create, ({ params }) => this.terminals.create(params))
      .onRequest(methods.client.terminal.output, ({ params }) => this.terminals.output(params))
      .onRequest(methods.client.terminal.waitForExit, ({ params }) =>
        this.terminals.waitForExit(params),
      )
      .onRequest(methods.client.terminal.kill, ({ params }) => this.terminals.kill(params))
      .onRequest(methods.client.terminal.release, ({ params }) => this.terminals.release(params))
      .onRequest(methods.client.session.requestPermission, ({ params }) =>
        this.handlePermission(params),
      )
      .onNotification(methods.client.session.update, ({ params }) => {
        this.handleSessionUpdate(params);
      })
      .connect(stream);

    this.connection = connection;
    void connection.closed.finally(() => {
      if (this.connection === connection) {
        this.connection = undefined;
        this.acpSessionId = undefined;
        this.connectPromise = undefined;
      }
    });

    const handshake = (async () => {
      const init = await connection.agent.request(methods.agent.initialize, {
        protocolVersion: PROTOCOL_VERSION,
        clientInfo: { name: "harness", version: "1.0.0" },
        clientCapabilities: {
          fs: { readTextFile: true, writeTextFile: true },
          terminal: true,
        },
      });

      const mcpServers = await this.resolveMcpServers(init.agentCapabilities?.mcpCapabilities);

      const acpSessionId = this.storageHost?.use(ACP_SESSION_ID_META_KEY, z.string());
      const savedId = await acpSessionId?.get(this.options.sessionId);
      if (typeof savedId === "string" && savedId && init.agentCapabilities?.loadSession) {
        try {
          this.replayingLoad = true;
          const loaded = await connection.agent.request(methods.agent.session.load, {
            sessionId: savedId,
            cwd: this.options.cwd,
            mcpServers,
          });
          this.acpSessionId = savedId;
          this.needsHistorySeed = false;
          this.reportCapabilities(loaded.models, loaded.modes, loaded.configOptions);
          return;
        } catch {
          // Fall back to creating a fresh ACP session if loading fails.
        } finally {
          this.replayingLoad = false;
        }
      }

      const createSession = () =>
        connection.agent.request(methods.agent.session.new, {
          cwd: this.options.cwd,
          mcpServers,
        });

      let created;
      try {
        created = await createSession();
      } catch (error) {
        if (!isAuthRequiredError(error) || !init.authMethods?.length || !this.interaction) {
          throw error;
        }
        const chosenMethod = await this.promptAuthMethod(init.authMethods);
        if (!chosenMethod) throw error;
        await connection.agent.request(methods.agent.authenticate, { methodId: chosenMethod });
        created = await createSession();
      }
      this.acpSessionId = created.sessionId;
      this.needsHistorySeed = true;
      this.reportCapabilities(created.models, created.modes, created.configOptions);
      acpSessionId?.set(this.options.sessionId, created.sessionId);
    })();

    await Promise.race([handshake, exitError]);
  }

  private async resolveMcpServers(capabilities?: McpCapabilities): Promise<McpServer[]> {
    const list = await this.options.getMcpServers?.(capabilities);
    return list ? filterMcpServersByCapabilities(list, capabilities) : [];
  }

  private reportCapabilities(
    models: RawSessionModels | null | undefined,
    modes?: RawSessionModes | null,
    configOptions?: readonly RawSessionConfigOption[] | null,
  ): void {
    const mapped = mapSessionCapabilities(models, modes, configOptions);
    if (!mapped) return;
    this.currentModelId = mapped.currentModelId;
    this.modelConfigId = mapped.modelConfigId;
    this.availableModelIds = new Set(mapped.models.map((m) => m.id));
    this.currentThoughtLevel = mapped.currentThoughtLevel;
    this.thoughtConfigId = mapped.thoughtConfigId;
    this.availableThoughtLevels = new Set(mapped.thoughtLevels);
    this.currentModeId = mapped.currentModeId;
    this.modeConfigId = mapped.modeConfigId;
    this.availableModeIds = new Set(mapped.modes.map((m) => m.id));
    this.options.onCapabilities?.({
      models: mapped.models,
      currentModelId: mapped.currentModelId,
      modes: mapped.modes,
      currentModeId: mapped.currentModeId,
      contextWindow: this.contextWindow,
    });
  }

  private async promptAuthMethod(
    authMethods: readonly { readonly id: string; readonly name: string; readonly description?: string | null }[],
  ): Promise<string | undefined> {
    if (!this.interaction) return undefined;
    const result = await this.interaction.request<UserInputResponse>(
      ApprovalInteraction.create({
        callId: `acp-auth-${Date.now()}`,
        questions: [
          {
            id: "authMethod",
            header: "Sign in",
            question: "This ACP agent requires authentication. Choose a sign-in method:",
            options: authMethods.map((method) => ({
              label: method.name,
              description: method.description ?? method.id,
            })),
          },
        ],
      }),
    );
    if (result.status !== "resolved") return undefined;
    const chosenLabel = result.data.answers[0]?.selected[0];
    return authMethods.find((method) => method.name === chosenLabel)?.id;
  }

  private async handlePermission(
    params: RequestPermissionRequest,
  ): Promise<RequestPermissionResponse> {
    const { options, toolCall } = params;
    if (options.length === 0) {
      return { outcome: { outcome: "cancelled" } };
    }

    if (this.options.permissionMode === "auto" || !this.interaction) {
      const preferred =
        options.find((opt) => opt.kind === "allow_once" || opt.kind === "allow_always") ??
        options[0]!;
      return { outcome: { outcome: "selected", optionId: preferred.optionId } };
    }

    const title = toolCall.title || "Tool permission";
    const questionText = `Allow ${title}?`;
    const result = await this.interaction.request<UserInputResponse>(
      ApprovalInteraction.create({
        callId: toolCall.toolCallId,
        questions: [
          {
            id: "permission",
            header: "Permission",
            question: questionText,
            options: options.map((opt) => ({
              label: opt.name,
              description: opt.kind,
            })),
          },
        ],
      }),
      { signal: this.activeTurn?.signal },
    );

    if (result.status !== "resolved") {
      return { outcome: { outcome: "cancelled" } };
    }
    const chosenLabel = result.data.answers[0]?.selected[0];
    const matched = options.find((opt) => opt.name === chosenLabel);
    return matched
      ? { outcome: { outcome: "selected", optionId: matched.optionId } }
      : { outcome: { outcome: "cancelled" } };
  }

  private handleSessionUpdate(notification: SessionNotification): void {
    const update = notification.update;
    if (update.sessionUpdate === "available_commands_update") {
      this.availableCommands = update.availableCommands;
      return;
    }
    if (update.sessionUpdate === "session_info_update") {
      if (update.title) this.options.onTitle?.(update.title);
      return;
    }
    if (update.sessionUpdate === "config_option_update") {
      this.reportCapabilities(undefined, undefined, update.configOptions);
      return;
    }
    if (update.sessionUpdate === "current_mode_update") {
      this.currentModeId = update.currentModeId;
      return;
    }
    if (this.replayingLoad) return;

    const turn = this.activeTurn;
    if (!turn) return;

    switch (update.sessionUpdate) {
      case "agent_message_chunk": {
        const text = acpContentToText(update.content);
        if (!text) break;
        appendTextBlock(turn, text);
        break;
      }
      case "agent_thought_chunk": {
        const text = acpContentToText(update.content);
        if (!text) break;
        appendThinkingBlock(turn, text);
        break;
      }
      case "tool_call": {
        const toolCallId = brand<ToolCallId>(update.toolCallId);
        const name = update.title || update.kind || "tool";
        const rawInput = update.rawInput ?? (update as { args?: unknown }).args;
        const hasInput = rawInput !== undefined;
        const args = hasInput ? safeJson(rawInput) : "{}";
        const outputText = formatToolContent(update.content, update.rawOutput);
        const tracked: TrackedToolCall = {
          id: toolCallId,
          name,
          arguments: args,
          hasInput,
          outputText,
          emittedOutput: "",
          isError: update.status === "failed",
          completed: update.status === "completed" || update.status === "failed",
        };
        turn.toolCalls.set(toolCallId, tracked);
        turn.toolOrder.push(toolCallId);
        startToolCallBlock(turn, tracked);
        endToolCallBlock(turn, tracked);
        if (outputText) {
          this.emitToolOutput(tracked, outputText);
        }
        break;
      }
      case "tool_call_update": {
        const toolCallId = brand<ToolCallId>(update.toolCallId);
        let tracked = turn.toolCalls.get(toolCallId);
        if (!tracked) {
          const name = update.title || update.kind || "tool";
          tracked = {
            id: toolCallId,
            name,
            arguments: "{}",
            hasInput: false,
            outputText: "",
            emittedOutput: "",
            isError: false,
            completed: false,
          };
          turn.toolCalls.set(toolCallId, tracked);
          turn.toolOrder.push(toolCallId);
          startToolCallBlock(turn, tracked);
        }
        let changed = false;
        if (update.title && update.title !== tracked.name) {
          tracked.name = update.title;
          changed = true;
        }
        const rawInput = update.rawInput ?? (update as { args?: unknown }).args;
        if (rawInput !== undefined) {
          const nextArgs = safeJson(rawInput);
          if (!tracked.hasInput || nextArgs !== tracked.arguments) {
            tracked.arguments = nextArgs;
            tracked.hasInput = true;
            changed = true;
          }
        }
        if (changed) {
          endToolCallBlock(turn, tracked);
        }
        const deltaText = formatToolContent(update.content, update.rawOutput);
        if (deltaText) {
          this.emitToolOutput(tracked, deltaText);
        }
        if (update.status === "failed") tracked.isError = true;
        if (update.status === "completed" || update.status === "failed") tracked.completed = true;
        break;
      }
      case "usage_update": {
        if (typeof update.size === "number" && update.size > 0) {
          this.contextWindow = update.size;
        }
        break;
      }
      case "plan": {
        const lines = update.entries
          .map((entry) => `- [${entry.status}] ${entry.content}`)
          .join("\n");
        if (lines) {
          const text = `Plan:\n${lines}\n`;
          appendThinkingBlock(turn, text);
        }
        break;
      }
    }
  }

  private emitToolOutput(tracked: TrackedToolCall, text: string): void {
    tracked.outputText = text;
    if (!this.toolCall) return;
    const delta = text.startsWith(tracked.emittedOutput)
      ? text.slice(tracked.emittedOutput.length)
      : tracked.emittedOutput
        ? `\n${text}`
        : text;
    if (delta) {
      tracked.emittedOutput = text;
      this.toolCall.reportOutput(tracked.id, delta);
    }
  }
}

export function extractPromptBlocks(
  messages: readonly unknown[],
  includeHistory = false,
): AcpContentBlock[] {
  let lastAssistantIndex = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i] instanceof AssistantMessage) {
      lastAssistantIndex = i;
      break;
    }
  }

  const userMessages: UserMessage[] = [];
  const trailingDevelopers: DeveloperMessage[] = [];
  for (let i = lastAssistantIndex + 1; i < messages.length; i++) {
    const msg = messages[i];
    if (msg instanceof UserMessage) userMessages.push(msg);
    else if (msg instanceof DeveloperMessage) trailingDevelopers.push(msg);
  }

  const blocks: AcpContentBlock[] = [];
  if (includeHistory && lastAssistantIndex >= 0) {
    const historyLines: string[] = [];
    for (let i = 0; i <= lastAssistantIndex; i++) {
      const msg = messages[i];
      if (msg instanceof UserMessage) {
        const text = extractText(msg.content).trim();
        if (text) historyLines.push(`User: ${text}`);
      } else if (msg instanceof AssistantMessage) {
        const text = extractText(msg.content).trim();
        if (text) historyLines.push(`Assistant: ${text}`);
      } else if (msg instanceof DeveloperMessage) {
        const text = extractText(msg.content).trim();
        if (text) historyLines.push(`Context: ${text}`);
      }
    }
    if (historyLines.length > 0) {
      blocks.push({
        type: "text",
        text: `<conversation_history>\n${historyLines.join("\n\n")}\n</conversation_history>`,
      });
    }
  }

  for (const dev of trailingDevelopers) {
    const text = extractText(dev.content).trim();
    if (text) {
      blocks.push({ type: "text", text: `<instructions>\n${text}\n</instructions>` });
    }
  }

  for (const msg of userMessages) {
    const startLen = blocks.length;
    for (const block of msg.content) {
      if (block instanceof TextBlock && block.text) {
        blocks.push({ type: "text", text: block.text });
      } else if (block instanceof ImageBlock && block.data) {
        blocks.push({ type: "image", data: block.data, mimeType: block.mimeType });
      }
    }
    if (blocks.length === startLen) {
      const text = extractText(msg.content);
      if (text) blocks.push({ type: "text", text });
    }
  }
  return blocks;
}

function acpContentToText(content: AcpContentBlock): string {
  if (content.type === "text") return content.text;
  if (content.type === "resource_link") return `[${content.name}](${content.uri})`;
  if (content.type === "resource") {
    return "text" in content.resource ? content.resource.text : `[resource: ${content.resource.uri}]`;
  }
  return "";
}

function formatToolContent(
  content: readonly ToolCallContent[] | null | undefined,
  rawOutput: unknown,
): string {
  const parts: string[] = [];
  for (const item of content ?? []) {
    if (item.type === "content") {
      const text = acpContentToText(item.content);
      if (text) parts.push(text);
    } else if (item.type === "diff") {
      parts.push(`Modified ${item.path}`);
    } else if (item.type === "terminal") {
      parts.push(`[terminal: ${item.terminalId}]`);
    }
  }
  if (parts.length > 0) return parts.join("\n");
  if (rawOutput === undefined || rawOutput === null) return "";
  return typeof rawOutput === "string" ? rawOutput : safeJson(rawOutput);
}

function appendTextBlock(turn: ActiveTurn, text: string): void {
  const { blocks } = turn;
  let index = blocks.length - 1;
  const last = blocks[index];
  if (last instanceof TextBlock) {
    blocks[index] = TextBlock.create({ text: last.text + text });
  } else {
    endLastBlock(turn);
    index = blocks.push(TextBlock.create({ text })) - 1;
    turn.pushChunk(TextStartChunk.create({ index }));
  }
  turn.pushChunk(TextDeltaChunk.create({ index, delta: text }));
}

function appendThinkingBlock(turn: ActiveTurn, thinking: string): void {
  const { blocks } = turn;
  let index = blocks.length - 1;
  const last = blocks[index];
  if (last instanceof ThinkingBlock) {
    blocks[index] = ThinkingBlock.create({ thinking: last.thinking + thinking });
  } else {
    endLastBlock(turn);
    index = blocks.push(ThinkingBlock.create({ thinking })) - 1;
    turn.pushChunk(ThinkingStartChunk.create({ index }));
  }
  turn.pushChunk(ThinkingDeltaChunk.create({ index, delta: thinking }));
}

function endLastBlock(turn: ActiveTurn): void {
  const index = turn.blocks.length - 1;
  const block = turn.blocks[index];
  if (block instanceof TextBlock) turn.pushChunk(TextEndChunk.create({ index, block }));
  else if (block instanceof ThinkingBlock) turn.pushChunk(ThinkingEndChunk.create({ index, block }));
}

function startToolCallBlock(turn: ActiveTurn, tracked: TrackedToolCall): void {
  endLastBlock(turn);
  const block = ToolCallBlock.create({
    id: tracked.id,
    name: tracked.name,
    arguments: tracked.arguments,
  });
  const index = turn.blocks.push(block) - 1;
  turn.pushChunk(ToolCallStartChunk.create({ index, id: tracked.id, name: tracked.name }));
}

function endToolCallBlock(turn: ActiveTurn, tracked: TrackedToolCall): void {
  const index = turn.blocks.findLastIndex(
    (b) => b instanceof ToolCallBlock && b.id === tracked.id,
  );
  if (index === -1) return;
  const block = ToolCallBlock.create({
    id: tracked.id,
    name: tracked.name,
    arguments: tracked.arguments,
  });
  turn.blocks[index] = block;
  turn.pushChunk(ToolCallEndChunk.create({ index, block }));
}

function mapStopReason(reason: string, aborted?: boolean): LlmErrorInfo | undefined {
  if (aborted || reason === "cancelled") return AbortedErrorInfo.create({});
  if (reason === "max_tokens") return MaxTokensErrorInfo.create({});
  return undefined;
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

interface RawSessionModels {
  readonly availableModels: readonly {
    readonly modelId: string;
    readonly name: string;
    readonly description?: string | null;
  }[];
  readonly currentModelId: string;
}

interface RawSessionModes {
  readonly availableModes: readonly {
    readonly id: string;
    readonly name: string;
    readonly description?: string | null;
  }[];
  readonly currentModeId: string;
}

interface RawSessionConfigOption {
  readonly id: string;
  readonly category?: string | null;
  readonly type: string;
  readonly currentValue?: string | boolean;
  readonly options?: readonly (
    | { readonly value: string; readonly name: string; readonly description?: string | null }
    | { readonly options: readonly { readonly value: string; readonly name: string; readonly description?: string | null }[] }
  )[];
}

function isAuthRequiredError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === -32000;
}

function mergeUsage(
  promptUsage:
    | {
        readonly inputTokens?: number | null;
        readonly outputTokens?: number | null;
        readonly cachedReadTokens?: number | null;
        readonly cachedWriteTokens?: number | null;
        readonly totalTokens?: number | null;
      }
    | null
    | undefined,
  turnUsage: LlmUsage | undefined,
): LlmUsage | undefined {
  if (!promptUsage && !turnUsage) return undefined;
  const usage = turnUsage ? new LlmUsage(turnUsage) : new LlmUsage();
  const inputTokens = promptUsage?.inputTokens ?? usage.get(InputTokensField);
  const outputTokens = promptUsage?.outputTokens ?? usage.get(OutputTokensField);
  const cacheReadTokens = promptUsage?.cachedReadTokens ?? usage.get(CacheReadTokensField);
  const cacheWriteTokens = promptUsage?.cachedWriteTokens ?? usage.get(CacheWriteTokensField);
  if (inputTokens != null) usage.set(InputTokensField, inputTokens);
  if (outputTokens != null) usage.set(OutputTokensField, outputTokens);
  if (cacheReadTokens != null) usage.set(CacheReadTokensField, cacheReadTokens);
  if (cacheWriteTokens != null) usage.set(CacheWriteTokensField, cacheWriteTokens);
  return usage;
}

function flattenSelectOptions(
  options: RawSessionConfigOption["options"],
): readonly { readonly value: string; readonly name: string; readonly description?: string | null }[] {
  if (!options) return [];
  const out: { readonly value: string; readonly name: string; readonly description?: string | null }[] = [];
  for (const item of options) {
    if ("value" in item) out.push(item);
    else if ("options" in item) out.push(...item.options);
  }
  return out;
}

function mapSessionCapabilities(
  models: RawSessionModels | null | undefined,
  modes?: RawSessionModes | null,
  configOptions?: readonly RawSessionConfigOption[] | null,
):
  | {
      readonly models: readonly AcpModelInfo[];
      readonly currentModelId?: ModelId;
      readonly modelConfigId?: string;
      readonly thoughtLevels: readonly string[];
      readonly currentThoughtLevel?: string;
      readonly thoughtConfigId?: string;
      readonly modes: readonly AcpModeInfo[];
      readonly currentModeId?: string;
      readonly modeConfigId?: string;
    }
  | undefined {
  const thoughtOption = configOptions?.find(
    (opt) => opt.type === "select" && (opt.category === "thought_level" || opt.id === "thought_level"),
  );
  const thoughtItems = thoughtOption ? flattenSelectOptions(thoughtOption.options) : [];
  const thoughtLevels = thoughtItems.map((item) => item.value);
  const currentThoughtLevel =
    thoughtOption && typeof thoughtOption.currentValue === "string"
      ? thoughtOption.currentValue
      : thoughtLevels[0];

  const modelOption = configOptions?.find(
    (opt) => opt.type === "select" && (opt.category === "model" || opt.id === "model"),
  );
  let mappedModels: AcpModelInfo[] = [];
  let currentModelId: ModelId | undefined;
  let modelConfigId: string | undefined;

  if (modelOption) {
    const items = flattenSelectOptions(modelOption.options);
    if (items.length > 0) {
      mappedModels = items.map((item) => ({
        id: brand<ModelId>(item.value),
        name: item.name,
        description: item.description ?? undefined,
        reasoning: thoughtLevels.length > 0 ? thoughtLevels : undefined,
        defaultReasoning: thoughtLevels.length > 0 ? currentThoughtLevel : undefined,
      }));
      currentModelId = brand<ModelId>(
        typeof modelOption.currentValue === "string" ? modelOption.currentValue : items[0]!.value,
      );
      modelConfigId = modelOption.id;
    }
  } else if (models && models.availableModels.length > 0) {
    mappedModels = models.availableModels.map((model) => ({
      id: brand<ModelId>(model.modelId),
      name: model.name,
      description: model.description ?? undefined,
      reasoning: thoughtLevels.length > 0 ? thoughtLevels : undefined,
      defaultReasoning: thoughtLevels.length > 0 ? currentThoughtLevel : undefined,
    }));
    currentModelId = brand<ModelId>(models.currentModelId);
  }

  const modeOption = configOptions?.find(
    (opt) => opt.type === "select" && (opt.category === "mode" || opt.id === "mode"),
  );
  let mappedModes: AcpModeInfo[] = [];
  let currentModeId: string | undefined;
  let modeConfigId: string | undefined;

  if (modeOption) {
    const items = flattenSelectOptions(modeOption.options);
    if (items.length > 0) {
      mappedModes = items.map((item) => ({
        id: item.value,
        name: item.name,
        description: item.description ?? undefined,
      }));
      currentModeId = typeof modeOption.currentValue === "string" ? modeOption.currentValue : items[0]!.value;
      modeConfigId = modeOption.id;
    }
  } else if (modes && modes.availableModes.length > 0) {
    mappedModes = modes.availableModes.map((mode) => ({
      id: mode.id,
      name: mode.name,
      description: mode.description ?? undefined,
    }));
    currentModeId = modes.currentModeId;
  }

  if (mappedModels.length === 0 && mappedModes.length === 0) return undefined;
  return {
    models: mappedModels,
    currentModelId,
    modelConfigId,
    thoughtLevels,
    currentThoughtLevel,
    thoughtConfigId: thoughtOption?.id,
    modes: mappedModes,
    currentModeId,
    modeConfigId,
  };
}

export interface ProbeAcpModelsOptions {
  readonly command: string;
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly cwd: string;
  readonly timeoutMs?: number;
}

export async function probeAcpModels(
  options: ProbeAcpModelsOptions,
): Promise<AcpSessionCapabilities> {
  const child = spawn(options.command, [...options.args], {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const spawnError = new Promise<never>((_, reject) => {
    child.once("error", reject);
  });
  const stream = ndJsonStream(
    Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
    Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
  );
  const connection = createAcpClient({ name: "harness" }).connect(stream);
  const timeoutMs = options.timeoutMs ?? 15_000;
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    const probe = (async () => {
      await connection.agent.request(methods.agent.initialize, {
        protocolVersion: PROTOCOL_VERSION,
        clientInfo: { name: "harness", version: "1.0.0" },
        clientCapabilities: {},
      });
      const created = await connection.agent.request(methods.agent.session.new, {
        cwd: options.cwd,
        mcpServers: [],
      });
      return (
        mapSessionCapabilities(created.models, created.modes, created.configOptions) ?? {
          models: [],
          modes: [],
        }
      );
    })();

    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("ACP model probe timed out")), timeoutMs);
    });

    return await Promise.race([probe, timeout, spawnError]);
  } finally {
    if (timer) clearTimeout(timer);
    connection.close();
    if (!child.killed) child.kill("SIGTERM");
  }
}

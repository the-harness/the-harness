import { randomUUID } from "node:crypto";
import { ImageStorageService } from "@harness/image-storage";
import { statSync } from "node:fs";
import { basename, isAbsolute, resolve } from "node:path";
import {
  agent,
  methods,
  PROTOCOL_VERSION,
  RequestError,
  type AgentApp,
  type AgentContext,
  type ClientCapabilities,
  type Implementation,
  type InitializeRequest,
  type InitializeResponse,
  type ListSessionsRequest,
  type ListSessionsResponse,
  type LoadSessionRequest,
  type LoadSessionResponse,
  type NewSessionRequest,
  type NewSessionResponse,
  type PromptRequest,
  type PromptResponse,
  type ResumeSessionRequest,
  type ResumeSessionResponse,
  type SessionConfigOption,
  type SessionInfo,
  type SessionUpdate,
  type SetSessionConfigOptionRequest,
  type SetSessionConfigOptionResponse,
  type SetSessionModeRequest,
  type SetSessionModeResponse,
} from "@agentclientprotocol/sdk";
import {
  AgentPresetRegistry,
  sessionPresetField,
  type AgentPresetId,
} from "@harness/agent-preset";
import { brand } from "@harness/brand";
import { ChatControlService } from "@harness/chat-control";
import { ChatTranscriptService } from "@harness/chat-transcript";
import { AgentLoop, StopField } from "@harness/agent-loop";
import { Context } from "@harness/context";
import { ContextSizeService } from "@harness/context-size";
import { inject, type Scope } from "@harness/di";
import {
  AbortedErrorInfo,
  TextDeltaChunk,
  ThinkingDeltaChunk,
  ToolCallDeltaChunk,
  ToolCallStartChunk,
  ToolResultMessage,
  UserMessage,
  type LlmChunk,
  type ToolCallId,
} from "@harness/llm";
import { ModelContextWindowField, type ModelId } from "@harness/model";
import { ModelProviderManager } from "@harness/model-provider";
import {
  ModelSelectionService,
  sessionModelIdField,
  SessionModelOptionsField,
} from "@harness/model-selection";
import { McpService } from "@harness/mcp";
import { sessionUpdatedAtField } from "@harness/session-digest/types";
import { SessionDigestStore } from "@harness/session-digest";
import {
  SessionDigest,
  sessionCreatedAtField,
  sessionParentIdField,
  sessionWorkspaceIdField,
} from "@harness/session-digest/types";
import { SessionDraftService } from "@harness/session-draft";
import { SessionManager } from "@harness/session-manager";
import { SessionRuntimeManager } from "@harness/session-runtime";
import type { SessionId } from "@harness/session-manager/types";
import { sessionTitleField } from "@harness/session-title/types";
import { SkillsService } from "@harness/skills";
import { SqliteService } from "@harness/sqlite";
import { NestedToolCaller, ToolCallService } from "@harness/tool-call";
import { SlashCommandRegistry } from "@harness/slash-commands";
import { OsFsPath } from "@harness/fs";
import { HarnessIdentityService } from "@harness/harness-identity";
import type { HarnessId } from "@harness/harness-identity/types";
import { WorkspaceCatalog } from "@harness/workspace-catalog";
import type { Workspace, WorkspaceId } from "@harness/workspace-catalog/types";
import {
  buildAvailableCommands,
  buildSessionConfigOptions,
  buildSessionModes,
} from "./config-options.ts";
import {
  acpPromptToHarnessContent,
  harnessContentToToolCallContent,
  inferToolKind,
} from "./content.ts";
import { startInteractionBridge } from "./interaction-bridge.ts";
import { mountAcpMcpServers } from "./mcp.ts";
import { replaySessionHistory } from "./replay.ts";

function firstLocalFolder(
  ws: Pick<Workspace, "executors"> | undefined,
  selfHarnessId?: HarnessId,
): string | undefined {
  return ws?.executors
    .find((exec) => exec.executorId === undefined)
    ?.folders.find((folder) => selfHarnessId === undefined || folder.harnessId === selfHarnessId)
    ?.path;
}

const DEFAULT_PAGE_SIZE = 50;

export interface AcpServerOptions {
  readonly agentInfo?: Implementation;
  readonly defaultPresetId?: AgentPresetId;
  readonly defaultModelId?: ModelId;
  readonly sessionListPageSize?: number;
}

type AcpTurnEvent =
  | { readonly kind: "chunk"; readonly chunk: LlmChunk }
  | { readonly kind: "output"; readonly id: ToolCallId; readonly delta: string }
  | { readonly kind: "assistant" }
  | { readonly kind: "tool-result"; readonly result: ToolResultMessage };

// Ordered hand-off from the turn's hooks to the prompt loop.
class AcpTurnEvents implements AsyncIterable<AcpTurnEvent> {
  private readonly queue: AcpTurnEvent[] = [];
  private wake: (() => void) | undefined;
  private closed = false;

  push(event: AcpTurnEvent): void {
    if (this.closed) return;
    this.queue.push(event);
    const wake = this.wake;
    this.wake = undefined;
    wake?.();
  }

  close(): void {
    this.closed = true;
    const wake = this.wake;
    this.wake = undefined;
    wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<AcpTurnEvent> {
    for (;;) {
      const event = this.queue.shift();
      if (event !== undefined) {
        yield event;
        continue;
      }
      if (this.closed) return;
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
    }
  }
}

interface AcpSessionEntry {
  readonly sessionId: SessionId;
  readonly disposeMcp: () => void;
  tail: Promise<void>;
  activeAbort?: AbortController;
  cancelled: boolean;
}

function validateCwd(cwd: string): string {
  if (!cwd || !isAbsolute(cwd)) {
    throw RequestError.invalidParams(undefined, `cwd must be an absolute path: ${cwd}`);
  }
  const resolved = resolve(cwd);
  try {
    if (!statSync(resolved).isDirectory()) {
      throw RequestError.invalidParams(undefined, `cwd is not a directory: ${resolved}`);
    }
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw RequestError.invalidParams(undefined, `cwd does not exist: ${resolved}`);
  }
  return resolved;
}

function parseToolArgs(raw: string): Record<string, unknown> | undefined {
  if (!raw.trim()) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : { raw };
  } catch {
    return { raw };
  }
}

export class AcpServer {
  private readonly workspaceCatalog: WorkspaceCatalog;
  private readonly identity: HarnessIdentityService | undefined;
  private readonly sessionManager: SessionManager;
  private readonly sessionDrafts: SessionDraftService | undefined;
  private readonly sessionRuntime: SessionRuntimeManager;
  private readonly digestStore: SessionDigestStore | undefined;
  private readonly sqlite: SqliteService | undefined;
  private readonly presetRegistry: AgentPresetRegistry;
  private readonly llm: ModelProviderManager;
  private readonly mcp: McpService;

  private readonly entries = new Map<SessionId, AcpSessionEntry>();
  private clientCapabilities: ClientCapabilities | undefined;
  private readonly agentInfo: Implementation;
  private readonly defaultPresetId: AgentPresetId | undefined;
  private readonly defaultModelId: ModelId | undefined;
  private readonly pageSize: number;

  constructor(private readonly rootScope: Scope, options: AcpServerOptions = {}) {
    this.workspaceCatalog = rootScope.get(WorkspaceCatalog);
    this.identity = rootScope.getOptional(HarnessIdentityService);
    this.sessionManager = rootScope.get(SessionManager);
    this.sessionDrafts = rootScope.getOptional(SessionDraftService);
    this.sessionRuntime = rootScope.get(SessionRuntimeManager);
    this.digestStore = rootScope.getOptional(SessionDigestStore);
    this.sqlite = rootScope.getOptional(SqliteService);
    this.presetRegistry = rootScope.get(AgentPresetRegistry);
    this.llm = rootScope.get(ModelProviderManager);
    this.mcp = rootScope.get(McpService);

    this.agentInfo = options.agentInfo ?? {
      name: "harness",
      version: "0.1.0",
      title: "Harness",
    };
    this.defaultPresetId = options.defaultPresetId;
    this.defaultModelId = options.defaultModelId;
    this.pageSize = Math.max(1, options.sessionListPageSize ?? DEFAULT_PAGE_SIZE);
  }

  private resolveOrCreateWorkspace(cwd: string): Workspace {
    const normalized = validateCwd(cwd);
    const existing = this.workspaceCatalog.items.find((ws) => {
      const local = firstLocalFolder(ws, this.identity?.id);
      return Boolean(local && resolve(local) === normalized);
    });
    if (existing) return existing;
    const harnessId = this.identity?.id ?? brand<HarnessId>("local");
    const created: Workspace = {
      id: brand<WorkspaceId>(randomUUID()),
      name: basename(normalized) || normalized,
      executors: [{ folders: [OsFsPath.create({ harnessId, path: normalized })] }],
    };
    this.workspaceCatalog.host.items.push(created);
    return created;
  }

  private async requireSessionScope(sessionId: SessionId): Promise<{
    readonly id: SessionId;
    readonly isDraft: boolean;
    readonly scope: Scope;
    readonly digest: SessionDigest | undefined;
  }> {
    if (!(await this.sessionManager.exists(sessionId))) {
      throw RequestError.invalidParams(undefined, `Unknown session: ${sessionId}`);
    }
    const scope = await this.sessionRuntime.activate(sessionId);
    return {
      id: sessionId,
      isDraft: this.sessionDrafts?.isDraft(sessionId) === true,
      scope,
      digest: (await this.digestStore?.load(sessionId)) ?? this.digestStore?.digests.get(sessionId),
    };
  }

  private ensureEntry(sessionId: SessionId, disposeMcp: () => void = () => {}): AcpSessionEntry {
    const existing = this.entries.get(sessionId);
    if (existing) return existing;
    const entry: AcpSessionEntry = {
      sessionId,
      disposeMcp,
      tail: Promise.resolve(),
      cancelled: false,
    };
    this.entries.set(sessionId, entry);
    return entry;
  }

  private enqueueUpdate(
    entry: AcpSessionEntry,
    client: AgentContext,
    update: SessionUpdate,
  ): Promise<void> {
    const next = entry.tail.then(() =>
      client.notify(methods.client.session.update, {
        sessionId: entry.sessionId,
        update,
      }),
    );
    entry.tail = next.catch(() => {});
    return next;
  }

  private configOptionsFor(digest: SessionDigest | undefined): SessionConfigOption[] {
    return buildSessionConfigOptions({
      models: this.llm.models,
      presetRegistry: this.presetRegistry,
      digest,
    });
  }

  private emitAvailableCommands(
    entry: AcpSessionEntry,
    scope: Scope,
    client: AgentContext,
    cwd: string | undefined,
  ): void {
    const slashCommands = scope.get(SlashCommandRegistry);
    const skills = scope.get(SkillsService);
    const availableCommands = buildAvailableCommands({
      slashCommands,
      skills,
      cwd,
    });
    if (availableCommands.length > 0) {
      void this.enqueueUpdate(entry, client, {
        sessionUpdate: "available_commands_update",
        availableCommands,
      });
    }
  }

  initialize(params: InitializeRequest): InitializeResponse {
    this.clientCapabilities = params.clientCapabilities;
    const protocolVersion =
      typeof params.protocolVersion === "number"
        ? Math.min(params.protocolVersion, PROTOCOL_VERSION)
        : PROTOCOL_VERSION;
    return {
      protocolVersion,
      agentInfo: this.agentInfo,
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: {
          image: true,
          audio: false,
          embeddedContext: true,
        },
        mcpCapabilities: {
          http: true,
          sse: false,
        },
        sessionCapabilities: {
          list: {},
          resume: {},
          close: {},
        },
      },
      authMethods: [],
    };
  }

  async newSession(params: NewSessionRequest, client: AgentContext): Promise<NewSessionResponse> {
    const workspace = this.resolveOrCreateWorkspace(params.cwd);
    const workspacePresetId = workspace.defaultPresetId;
    const presetId =
      this.defaultPresetId ??
      (workspacePresetId !== undefined ? brand<AgentPresetId>(workspacePresetId) : undefined) ??
      this.presetRegistry.defaultId.value;
    const modelId = this.defaultModelId ?? this.llm.models[0]?.id;

    // Create as draft so session/set_mode can switch preset before the first prompt.
    const id = brand<SessionId>(randomUUID());
    const initialDigest = this.digestStore?.get(id);
    if (initialDigest) {
      initialDigest.set(sessionWorkspaceIdField, workspace.id);
      initialDigest.set(sessionCreatedAtField, Date.now());
      const preset = presetId !== undefined ? this.presetRegistry.presets.get(presetId) : undefined;
      if (preset !== undefined) initialDigest.set(sessionPresetField, preset);
      if (modelId !== undefined) initialDigest.set(sessionModelIdField, modelId);
    }
    this.sessionDrafts?.mark(id, workspace.id);
    await this.sessionManager.create(id);
    const { scope, digest } = await this.requireSessionScope(id);
    const disposeMcp = mountAcpMcpServers(this.mcp, params.mcpServers, id);
    const entry = this.ensureEntry(id, disposeMcp);
    this.emitAvailableCommands(entry, scope, client, firstLocalFolder(workspace, this.identity?.id));

    return {
      sessionId: id,
      modes: buildSessionModes(this.presetRegistry, digest?.get(sessionPresetField)?.id) ?? null,
      configOptions: this.configOptionsFor(digest),
    };
  }

  async loadSession(
    params: LoadSessionRequest,
    client: AgentContext,
  ): Promise<LoadSessionResponse> {
    const { digest } = await this.attachSession(params, client, true);
    return {
      modes: buildSessionModes(this.presetRegistry, digest?.get(sessionPresetField)?.id) ?? null,
      configOptions: this.configOptionsFor(digest),
    };
  }

  async resumeSession(
    params: ResumeSessionRequest,
    client: AgentContext,
  ): Promise<ResumeSessionResponse> {
    const { digest } = await this.attachSession(params, client, false);
    return {
      modes: buildSessionModes(this.presetRegistry, digest?.get(sessionPresetField)?.id) ?? null,
      configOptions: this.configOptionsFor(digest),
    };
  }

  private async attachSession(
    params: { readonly sessionId: string; readonly cwd: string; readonly mcpServers: readonly unknown[] },
    client: AgentContext,
    replayHistory: boolean,
  ): Promise<{ readonly digest: SessionDigest | undefined }> {
    const sessionId = brand<SessionId>(params.sessionId);
    const { scope, digest } = await this.requireSessionScope(sessionId);
    const cwd = validateCwd(params.cwd);
    const ws = this.workspaceCatalog.resolve(digest?.get(sessionWorkspaceIdField));
    const wsLocalPath = firstLocalFolder(ws, this.identity?.id);
    if (ws && wsLocalPath === undefined) {
      throw RequestError.invalidParams(
        undefined,
        `Session ${sessionId} belongs to a remote workspace without a local folder on this host`,
      );
    }
    if (wsLocalPath && resolve(wsLocalPath) !== cwd) {
      throw RequestError.invalidParams(
        undefined,
        `Session ${sessionId} belongs to ${wsLocalPath}, not ${cwd}`,
      );
    }

    const prev = this.entries.get(sessionId);
    prev?.disposeMcp();
    const disposeMcp = mountAcpMcpServers(this.mcp, params.mcpServers as never, sessionId);
    const entry: AcpSessionEntry = {
      sessionId,
      disposeMcp,
      tail: prev?.tail ?? Promise.resolve(),
      cancelled: false,
    };
    this.entries.set(sessionId, entry);
    if (replayHistory) {
      const transcript = scope.getOptional(ChatTranscriptService);
      if (transcript) {
        await replaySessionHistory(transcript, (update) => this.enqueueUpdate(entry, client, update));
      }
    }
    this.emitAvailableCommands(entry, scope, client, cwd);
    return { digest };
  }

  async listSessions(params: ListSessionsRequest): Promise<ListSessionsResponse> {
    const cwdFilter = params.cwd ? validateCwd(params.cwd) : undefined;
    const allIds = this.sqlite
      ? (await this.sqlite.read<{ readonly id: string }>("SELECT id FROM sessions")).map((r) =>
          brand<SessionId>(r.id),
        )
      : [...(this.digestStore?.digests.keys() ?? [])];
    if (this.digestStore && allIds.length > 0) {
      await this.digestStore.loadMany(allIds);
    }
    const filtered = allIds.filter((id) => {
      if (this.sessionDrafts?.isDraft(id)) return false;
      const digest = this.digestStore?.digests.get(id);
      if (digest?.get(sessionParentIdField) !== undefined) return false;
      const workspaceId = digest?.get(sessionWorkspaceIdField);
      const ws = this.workspaceCatalog.resolve(workspaceId);
      const wsLocalPath = firstLocalFolder(ws, this.identity?.id);
      if (ws && wsLocalPath === undefined) return false;
      if (!cwdFilter) return true;
      return Boolean(wsLocalPath && resolve(wsLocalPath) === cwdFilter);
    });

    const offset = params.cursor ? Number(params.cursor) : 0;
    if (!Number.isInteger(offset) || offset < 0) {
      throw RequestError.invalidParams(undefined, `Invalid cursor: ${params.cursor}`);
    }

    const slice = filtered.slice(offset, offset + this.pageSize);
    const nextOffset = offset + slice.length;
    const sessions: ListSessionsResponse["sessions"] = slice.map((id) => {
      const digest = this.digestStore?.digests.get(id);
      const workspaceId = digest?.get(sessionWorkspaceIdField);
      const ws = this.workspaceCatalog.resolve(workspaceId);
      const updatedAt =
        digest?.get(sessionUpdatedAtField) ?? digest?.get(sessionCreatedAtField) ?? 0;
      return {
        sessionId: id,
        cwd: firstLocalFolder(ws, this.identity?.id) ?? process.cwd(),
        title: digest?.get(sessionTitleField) ?? null,
        updatedAt: new Date(updatedAt).toISOString(),
      };
    });

    return {
      sessions,
      nextCursor: nextOffset < filtered.length ? String(nextOffset) : null,
    };
  }

  async closeSession(params: { readonly sessionId: SessionId }): Promise<Record<string, never>> {
    this.abortSession(params.sessionId);
    const entry = this.entries.get(params.sessionId);
    entry?.disposeMcp();
    this.entries.delete(params.sessionId);
    return {};
  }

  async deleteSession(params: { readonly sessionId: SessionId }): Promise<Record<string, never>> {
    await this.closeSession(params);
    this.sessionManager.remove(params.sessionId);
    return {};
  }

  async setMode(
    params: SetSessionModeRequest,
    client: AgentContext,
  ): Promise<SetSessionModeResponse> {
    const sessionId = brand<SessionId>(params.sessionId);
    const modeId = brand<AgentPresetId>(params.modeId);
    const { isDraft, digest } = await this.requireSessionScope(sessionId);
    const preset = this.presetRegistry.presets.get(modeId);
    if (!preset) {
      throw RequestError.invalidParams(undefined, `Unknown mode/preset: ${params.modeId}`);
    }
    if (!isDraft && digest?.get(sessionPresetField)?.id !== modeId) {
      throw RequestError.invalidParams(
        undefined,
        "Cannot change agent preset after the first turn has started",
      );
    }
    digest?.set(sessionPresetField, preset);
    const updated = (await this.requireSessionScope(sessionId)).digest;
    const entry = this.ensureEntry(sessionId);
    await this.enqueueUpdate(entry, client, {
      sessionUpdate: "current_mode_update",
      currentModeId: params.modeId,
    });
    await this.enqueueUpdate(entry, client, {
      sessionUpdate: "config_option_update",
      configOptions: this.configOptionsFor(updated),
    });
    return {};
  }

  async setConfigOption(
    params: SetSessionConfigOptionRequest,
    client: AgentContext,
  ): Promise<SetSessionConfigOptionResponse> {
    const sessionId = brand<SessionId>(params.sessionId);
    const { isDraft, scope, digest } = await this.requireSessionScope(sessionId);
    if (params.configId === "mode") {
      if (typeof params.value !== "string") {
        throw RequestError.invalidParams(undefined, `Invalid mode value: ${String(params.value)}`);
      }
      const modeId = brand<AgentPresetId>(params.value);
      const preset = this.presetRegistry.presets.get(modeId);
      if (!preset) {
        throw RequestError.invalidParams(undefined, `Invalid mode value: ${String(params.value)}`);
      }
      if (!isDraft && digest?.get(sessionPresetField)?.id !== modeId) {
        throw RequestError.invalidParams(
          undefined,
          "Cannot change agent preset after the first turn has started",
        );
      }
      digest?.set(sessionPresetField, preset);
      const entry = this.ensureEntry(sessionId);
      await this.enqueueUpdate(entry, client, {
        sessionUpdate: "current_mode_update",
        currentModeId: params.value,
      });
    } else if (params.configId === "model") {
      if (typeof params.value !== "string" || !this.llm.models.some((m) => m.id === params.value)) {
        throw RequestError.invalidParams(undefined, `Unknown model: ${String(params.value)}`);
      }
      digest?.set(sessionModelIdField, brand<ModelId>(params.value));
    } else if (params.configId === "thought_level") {
      if (typeof params.value !== "boolean" && typeof params.value !== "string") {
        throw RequestError.invalidParams(
          undefined,
          `Invalid thought_level value: ${String(params.value)}`,
        );
      }
      const currentModelId =
        digest?.get(sessionModelIdField) ?? scope.get(ModelSelectionService).model?.id;
      if (digest && currentModelId) {
        digest.set(SessionModelOptionsField, {
          ...digest.get(SessionModelOptionsField),
          reasoning: params.value,
        });
      }
    } else {
      throw RequestError.invalidParams(undefined, `Unknown config option: ${params.configId}`);
    }

    const updated = (await this.requireSessionScope(sessionId)).digest;
    const configOptions = this.configOptionsFor(updated);
    const entry = this.ensureEntry(sessionId);
    await this.enqueueUpdate(entry, client, {
      sessionUpdate: "config_option_update",
      configOptions,
    });
    return { configOptions };
  }

  async prompt(params: PromptRequest, client: AgentContext): Promise<PromptResponse> {
    const sessionId = brand<SessionId>(params.sessionId);
    const { isDraft, scope } = await this.requireSessionScope(sessionId);
    const entry = this.ensureEntry(sessionId);
    entry.cancelled = false;

    const turnAbort = new AbortController();
    entry.activeAbort = turnAbort;
    const stopInteractions = startInteractionBridge({
      sessionId,
      sessionScope: scope,
      client,
      capabilities: this.clientCapabilities,
      signal: turnAbort.signal,
    });

    const content = acpPromptToHarnessContent(params.prompt);
    const message = UserMessage.create({ content });

    const toolArgsByIndex = new Map<number, string>();
    const toolIdsByIndex = new Map<number, ToolCallId>();
    let messageId = randomUUID();
    let streamError: string | undefined;

    try {
      const stored = await scope.get(ImageStorageService).persistMessage(message);
      if (isDraft) {
        this.sessionDrafts?.undraft(sessionId);
        await scope.ready();
      }
      if (scope.get(ModelSelectionService).current === null) {
        throw RequestError.internalError(undefined, "No model selected");
      }
      const chatControl = scope.get(ChatControlService);
      const live = new AcpTurnEvents();
      const turnScope = scope.createChild({ id: `acp-turn:${randomUUID()}` });
      const closeTurn = () => live.close();
      try {
        turnScope.setup(() => {
          inject(AgentLoop).hooks.streamChunk.use((chunk, next) => {
            live.push({ kind: "chunk", chunk });
            return next();
          });
          inject(AgentLoop).hooks.handleOutput.use(async ({ response }, next) => {
            if (!response.error) live.push({ kind: "assistant" });
            return next();
          });
          const toolCalls = inject(ToolCallService);
          toolCalls.hooks.streamOutput.use(({ callId, delta }, next) => {
            live.push({ kind: "output", id: callId, delta });
            return next();
          });
          toolCalls.hooks.execute.use(async (input, next) => {
            const result = await next(input);
            if (!(input.caller instanceof NestedToolCaller)) {
              live.push({ kind: "tool-result", result });
            }
            return result;
          });
        });
        await turnScope.ready();
        if (turnAbort.signal.aborted) live.close();
        else turnAbort.signal.addEventListener("abort", closeTurn, { once: true });
        const idle = chatControl.waitForIdle(turnAbort.signal);
        chatControl.resume();
        scope.get(Context).pending.push(stored);
        if (chatControl.isRunning.value) chatControl.steer();
        void idle.then(() => live.close());
        for await (const event of live) {
          if (event.kind === "chunk") {
            const { chunk } = event;
            if (chunk instanceof TextDeltaChunk) {
              await this.enqueueUpdate(entry, client, {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: chunk.delta },
                messageId,
              });
            } else if (chunk instanceof ThinkingDeltaChunk) {
              await this.enqueueUpdate(entry, client, {
                sessionUpdate: "agent_thought_chunk",
                content: { type: "text", text: chunk.delta },
                messageId,
              });
            } else if (chunk instanceof ToolCallStartChunk) {
              toolIdsByIndex.set(chunk.index, chunk.id);
              toolArgsByIndex.set(chunk.index, "");
              await this.enqueueUpdate(entry, client, {
                sessionUpdate: "tool_call",
                toolCallId: chunk.id,
                title: chunk.name,
                name: chunk.name,
                kind: inferToolKind(chunk.name),
                status: "in_progress",
              });
            } else if (chunk instanceof ToolCallDeltaChunk) {
              const toolCallId = toolIdsByIndex.get(chunk.index);
              if (toolCallId === undefined) continue;
              const nextArgs = (toolArgsByIndex.get(chunk.index) ?? "") + chunk.delta;
              toolArgsByIndex.set(chunk.index, nextArgs);
              await this.enqueueUpdate(entry, client, {
                sessionUpdate: "tool_call_update",
                toolCallId,
                rawInput: parseToolArgs(nextArgs) ?? null,
              });
            }
          } else if (event.kind === "output") {
            await this.enqueueUpdate(entry, client, {
              sessionUpdate: "tool_call_update",
              toolCallId: event.id,
              status: "in_progress",
              content: [
                {
                  type: "content",
                  content: { type: "text", text: event.delta },
                },
              ],
            });
          } else if (event.kind === "assistant") {
            messageId = randomUUID();
          } else if (event.kind === "tool-result") {
            const toolContent = harnessContentToToolCallContent(event.result.content);
            await this.enqueueUpdate(entry, client, {
              sessionUpdate: "tool_call_update",
              toolCallId: event.result.toolCallId,
              status: event.result.isError ? "failed" : "completed",
              content: toolContent.length > 0 ? toolContent : null,
            });
          }
        }
      } finally {
        turnAbort.signal.removeEventListener("abort", closeTurn);
        turnScope.dispose();
      }

      const stop = scope.get(Context).state.get(StopField);
      if (stop !== undefined && !(stop instanceof AbortedErrorInfo) && stop.message) {
        streamError = stop.message;
      }

      const contextSize = scope.getOptional(ContextSizeService);
      const modelId = this.digestStore?.digests.get(sessionId)?.get(sessionModelIdField);
      const model = this.llm.models.find((m) => m.id === modelId);
      if (contextSize && model) {
        let used = 0;
        for (const msg of scope.get(Context).pending) {
          used += contextSize.sizeOf(msg);
        }
        if (used > 0) {
          await this.enqueueUpdate(entry, client, {
            sessionUpdate: "usage_update",
            used,
            size: model.get(ModelContextWindowField) ?? 0,
          });
        }
      }

      await entry.tail;

      if (entry.cancelled) {
        return { stopReason: "cancelled" };
      }
      if (streamError) {
        throw RequestError.internalError(undefined, streamError);
      }
      return { stopReason: "end_turn" };
    } finally {
      turnAbort.abort();
      stopInteractions();
      if (entry.activeAbort === turnAbort) {
        entry.activeAbort = undefined;
      }
    }
  }

  cancel(params: { readonly sessionId: SessionId }): void {
    this.abortSession(params.sessionId);
  }

  private abortSession(sessionId: SessionId): void {
    const entry = this.entries.get(sessionId);
    if (entry) {
      entry.cancelled = true;
      entry.activeAbort?.abort();
    }
    this.sessionRuntime.scopeOf(sessionId)?.getOptional(ChatControlService)?.abort();
  }

  dispose(): void {
    for (const sessionId of [...this.entries.keys()]) {
      this.abortSession(sessionId);
      this.entries.get(sessionId)?.disposeMcp();
    }
    this.entries.clear();
  }
}

export function createAcpApp(
  rootScope: Scope,
  options: AcpServerOptions = {},
): { readonly app: AgentApp; readonly server: AcpServer } {
  const server = new AcpServer(rootScope, options);
  const app = agent({ name: options.agentInfo?.name ?? "harness" })
    .onRequest(methods.agent.initialize, ({ params }) => server.initialize(params))
    .onRequest(methods.agent.authenticate, () => ({}))
    .onRequest(methods.agent.logout, () => ({}))
    .onRequest(methods.agent.session.new, ({ params, client }) => server.newSession(params, client))
    .onRequest(methods.agent.session.load, ({ params, client }) =>
      server.loadSession(params, client),
    )
    .onRequest(methods.agent.session.resume, ({ params, client }) =>
      server.resumeSession(params, client),
    )
    .onRequest(methods.agent.session.list, ({ params }) => server.listSessions(params))
    .onRequest(methods.agent.session.close, ({ params }) =>
      server.closeSession({ sessionId: brand<SessionId>(params.sessionId) }),
    )
    .onRequest(methods.agent.session.delete, ({ params }) =>
      server.deleteSession({ sessionId: brand<SessionId>(params.sessionId) }),
    )
    .onRequest(methods.agent.session.setMode, ({ params, client }) =>
      server.setMode(params, client),
    )
    .onRequest(methods.agent.session.setConfigOption, ({ params, client }) =>
      server.setConfigOption(params, client),
    )
    .onRequest(methods.agent.session.prompt, ({ params, client }) => server.prompt(params, client))
    .onNotification(methods.agent.session.cancel, ({ params }) => {
      server.cancel({ sessionId: brand<SessionId>(params.sessionId) });
    });
  return { app, server };
}

import { randomUUID } from "node:crypto";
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
import { AgentPresetRegistry, sessionPresetIdField, type AgentPresetId } from "@harness/agent-preset";
import { brand } from "@harness/brand";
import { ChatControlService } from "@harness/chat-control";
import { ChatTranscriptService } from "@harness/chat-transcript";
import { Context } from "@harness/context";
import { ContextSizeService } from "@harness/context-size";
import type { Scope } from "@harness/di";
import {
  AssistantMessage,
  LlmChunk,
  Message,
  TextBlock,
  TextDeltaChunk,
  ThinkingDeltaChunk,
  ToolCallDeltaChunk,
  ToolCallStartChunk,
  ToolResultMessage,
  UserMessage,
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
  sessionWorkspaceIdField,
} from "@harness/session-digest/types";
import { SessionManager, type Session } from "@harness/session-manager";
import type { SessionId } from "@harness/session-manager/types";
import { sessionTitleField } from "@harness/session-title/types";
import { SkillsService } from "@harness/skills";
import { SlashCommandRegistry } from "@harness/slash-commands";
import { WorkspaceCatalog } from "@harness/workspace-catalog";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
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

const DEFAULT_PAGE_SIZE = 50;

export interface AcpServerOptions {
  readonly agentInfo?: Implementation;
  readonly defaultPresetId?: AgentPresetId;
  readonly defaultModelId?: ModelId;
  readonly sessionListPageSize?: number;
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
  private readonly sessionManager: SessionManager;
  private readonly digestStore: SessionDigestStore | undefined;
  private readonly presetRegistry: AgentPresetRegistry;
  private readonly llm: ModelProviderManager;
  private readonly mcp: McpService;

  private readonly entries = new Map<SessionId, AcpSessionEntry>();
  private clientCapabilities: ClientCapabilities | undefined;
  private readonly agentInfo: Implementation;
  private readonly defaultPresetId: AgentPresetId | undefined;
  private readonly defaultModelId: ModelId | undefined;
  private readonly pageSize: number;

  constructor(
    private readonly rootScope: Scope,
    options: AcpServerOptions = {},
  ) {
    this.workspaceCatalog = rootScope.get(WorkspaceCatalog);
    this.sessionManager = rootScope.get(SessionManager);
    this.digestStore = rootScope.getOptional(SessionDigestStore);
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

  private resolveOrCreateWorkspace(cwd: string) {
    const normalized = validateCwd(cwd);
    const existing = this.workspaceCatalog.items.find(
      (ws) => ws.folders[0] && resolve(ws.folders[0]) === normalized,
    );
    if (existing) return existing;
    const created = {
      id: brand<WorkspaceId>(randomUUID()),
      name: basename(normalized) || normalized,
      folders: [normalized],
      instructions: "",
    };
    this.workspaceCatalog.host.items.push(created);
    return created;
  }

  private requireSessionScope(sessionId: SessionId): {
    readonly session: Session;
    readonly scope: Scope;
    readonly chatControl: ChatControlService;
    readonly digest: SessionDigest | undefined;
  } {
    const session = this.sessionManager.sessions.get(sessionId);
    if (!session) {
      throw RequestError.invalidParams(undefined, `Unknown session: ${sessionId}`);
    }
    return {
      session,
      scope: session.scope,
      chatControl: session.scope.get(ChatControlService),
      digest: this.digestStore.digests.get(sessionId),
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
    const digest = this.digestStore?.get(id);
    if (digest) {
      digest.set(sessionWorkspaceIdField, workspace.id);
      digest.set(sessionCreatedAtField, Date.now());
      if (presetId !== undefined) digest.set(sessionPresetIdField, presetId);
      if (modelId !== undefined) digest.set(sessionModelIdField, modelId);
    }
    await this.sessionManager.create({
      id,
      draft: true,
    });
    const { session, scope, digest } = this.requireSessionScope(id);
    const disposeMcp = mountAcpMcpServers(this.mcp, params.mcpServers, session.id);
    const entry = this.ensureEntry(session.id, disposeMcp);
    this.emitAvailableCommands(entry, scope, client, workspace.folders[0]);

    return {
      sessionId: session.id,
      modes: buildSessionModes(this.presetRegistry, digest?.get(sessionPresetIdField)) ?? null,
      configOptions: this.configOptionsFor(digest),
    };
  }

  async loadSession(
    params: LoadSessionRequest,
    client: AgentContext,
  ): Promise<LoadSessionResponse> {
    const sessionId = brand<SessionId>(params.sessionId);
    const { scope, digest } = this.requireSessionScope(sessionId);
    const cwd = validateCwd(params.cwd);
    const ws = this.workspaceCatalog.resolve(digest?.get(sessionWorkspaceIdField));
    if (ws?.folders[0] && resolve(ws.folders[0]) !== cwd) {
      throw RequestError.invalidParams(
        undefined,
        `Session ${sessionId} belongs to ${ws.folders[0]}, not ${cwd}`,
      );
    }

    const prev = this.entries.get(sessionId);
    prev?.disposeMcp();
    const disposeMcp = mountAcpMcpServers(this.mcp, params.mcpServers, sessionId);
    const entry: AcpSessionEntry = {
      sessionId,
      disposeMcp,
      tail: prev?.tail ?? Promise.resolve(),
      cancelled: false,
    };
    this.entries.set(sessionId, entry);

    await replaySessionHistory(
      scope.get(ChatTranscriptService),
      (update) => this.enqueueUpdate(entry, client, update),
    );
    this.emitAvailableCommands(entry, scope, client, cwd);

    return {
      modes: buildSessionModes(this.presetRegistry, digest?.get(sessionPresetIdField)) ?? null,
      configOptions: this.configOptionsFor(digest),
    };
  }

  async resumeSession(
    params: ResumeSessionRequest,
    client: AgentContext,
  ): Promise<ResumeSessionResponse> {
    const sessionId = brand<SessionId>(params.sessionId);
    const { scope, digest } = this.requireSessionScope(sessionId);
    const cwd = validateCwd(params.cwd);
    const ws = this.workspaceCatalog.resolve(digest?.get(sessionWorkspaceIdField));
    if (ws?.folders[0] && resolve(ws.folders[0]) !== cwd) {
      throw RequestError.invalidParams(
        undefined,
        `Session ${sessionId} belongs to ${ws.folders[0]}, not ${cwd}`,
      );
    }

    const prev = this.entries.get(sessionId);
    prev?.disposeMcp();
    const disposeMcp = mountAcpMcpServers(this.mcp, params.mcpServers, sessionId);
    const entry: AcpSessionEntry = {
      sessionId,
      disposeMcp,
      tail: prev?.tail ?? Promise.resolve(),
      cancelled: false,
    };
    this.entries.set(sessionId, entry);
    this.emitAvailableCommands(entry, scope, client, cwd);

    return {
      modes: buildSessionModes(this.presetRegistry, digest?.get(sessionPresetIdField)) ?? null,
      configOptions: this.configOptionsFor(digest),
    };
  }

  listSessions(params: ListSessionsRequest): ListSessionsResponse {
    const cwdFilter = params.cwd ? validateCwd(params.cwd) : undefined;
    const filtered = [...this.sessionManager.sessions.values()].filter((session) => {
      if (session.draft || session.parentId) return false;
      if (!cwdFilter) return true;
      const workspaceId = this.digestStore.digests.get(session.id)?.get(sessionWorkspaceIdField);
      const ws = this.workspaceCatalog.resolve(workspaceId);
      return Boolean(ws?.folders[0] && resolve(ws.folders[0]) === cwdFilter);
    });

    const offset = params.cursor ? Number(params.cursor) : 0;
    if (!Number.isInteger(offset) || offset < 0) {
      throw RequestError.invalidParams(undefined, `Invalid cursor: ${params.cursor}`);
    }

    const slice = filtered.slice(offset, offset + this.pageSize);
    const nextOffset = offset + slice.length;
    const sessions: SessionInfo[] = slice.map((session) => {
      const digest = this.digestStore.digests.get(session.id);
      const workspaceId = digest?.get(sessionWorkspaceIdField);
      const ws = this.workspaceCatalog.resolve(workspaceId);
      const updatedAt =
        digest?.get(sessionUpdatedAtField) ?? digest?.get(sessionCreatedAtField) ?? 0;
      return {
        sessionId: session.id,
        cwd: ws?.folders[0] ?? process.cwd(),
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
    const entry = this.entries.get(params.sessionId);
    if (entry) {
      entry.cancelled = true;
      entry.activeAbort?.abort();
      entry.disposeMcp();
      this.entries.delete(params.sessionId);
    }
    this.sessionManager.sessions.get(params.sessionId)?.scope.get(ChatControlService).abort();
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
    const { session, chat, digest } = this.requireSessionScope(sessionId);
    if (!this.presetRegistry.presets.has(modeId)) {
      throw RequestError.invalidParams(undefined, `Unknown mode/preset: ${params.modeId}`);
    }
    if (session.draft !== true && digest?.get(sessionPresetIdField) !== modeId) {
      throw RequestError.invalidParams(
        undefined,
        "Cannot change agent preset after the first turn has started",
      );
    }
    digest?.set(sessionPresetIdField, modeId);
    const updated = this.requireSessionScope(sessionId).digest;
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
    const { session, scope, digest } = this.requireSessionScope(sessionId);
    if (params.configId === "mode") {
      if (typeof params.value !== "string") {
        throw RequestError.invalidParams(undefined, `Invalid mode value: ${String(params.value)}`);
      }
      const modeId = brand<AgentPresetId>(params.value);
      if (!this.presetRegistry.presets.has(modeId)) {
        throw RequestError.invalidParams(undefined, `Invalid mode value: ${String(params.value)}`);
      }
      if (session.draft !== true && digest?.get(sessionPresetIdField) !== modeId) {
        throw RequestError.invalidParams(
          undefined,
          "Cannot change agent preset after the first turn has started",
        );
      }
      digest?.set(sessionPresetIdField, modeId);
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
        const allOptions = { ...digest.get(SessionModelOptionsField) };
        allOptions[currentModelId] = { ...allOptions[currentModelId], reasoning: params.value };
        digest.set(SessionModelOptionsField, allOptions);
      }
    } else {
      throw RequestError.invalidParams(undefined, `Unknown config option: ${params.configId}`);
    }

    const updated = this.requireSessionScope(sessionId).digest;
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
    const { session, scope, chatControl } = this.requireSessionScope(sessionId);
    const transcript = scope.get(ChatTranscriptService);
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
    const toolIdsByIndex = new Map<number, string>();
    let messageId = randomUUID();
    let streamError: string | undefined;

    try {
      if (session.draft === true) {
        chatControl.start(message);
      } else {
        scope.get(Context).pending.messages.push(message);
        if (chatControl.isRunning.value) chatControl.steer();
      }
      for await (const event of transcript.subscribe()) {
        if (event.type === "run_end") break;
        if (event.type === "chunk") {
          const chunk = LlmChunk.deserialize(event.chunk);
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
        } else if (event.type === "tool_output") {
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
        } else if (event.type === "message") {
          const decoded = Message.deserialize<Message>(event.message);
          if (decoded instanceof AssistantMessage) {
            messageId = randomUUID();
          } else if (decoded instanceof ToolResultMessage) {
            const toolContent = harnessContentToToolCallContent(decoded.content);
            await this.enqueueUpdate(entry, client, {
              sessionUpdate: "tool_call_update",
              toolCallId: decoded.toolCallId,
              status: decoded.isError ? "failed" : "completed",
              content: toolContent.length > 0 ? toolContent : null,
            });
          }
        } else if (event.type === "error") {
          streamError = event.message;
        }
      }

      const contextSize = scope.getOptional(ContextSizeService);
      const modelId = this.digestStore?.digests.get(sessionId)?.get(sessionModelIdField);
      const model = this.llm.models.find((m) => m.id === modelId);
      if (contextSize && model) {
        let used = 0;
        for (const msg of scope.get(Context).pending.messages) {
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
    const entry = this.entries.get(params.sessionId);
    if (entry) {
      entry.cancelled = true;
      entry.activeAbort?.abort();
    }
    this.sessionManager.sessions.get(params.sessionId)?.scope.get(ChatControlService).abort();
  }

  dispose(): void {
    for (const entry of this.entries.values()) {
      entry.cancelled = true;
      entry.activeAbort?.abort();
      entry.disposeMcp();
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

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
import { AgentPresetRegistry } from "@harness/agent-preset";
import { ChatSession } from "@harness/chat-session";
import { ContextSizeService } from "@harness/context-size";
import type { Scope } from "@harness/di";
import {
  AssistantMessage,
  LlmService,
  Message,
  TextBlock,
  ToolResultMessage,
  UserMessage,
} from "@harness/llm";
import { McpService } from "@harness/mcp";
import { SessionCatalog, type SessionSummary } from "@harness/session-catalog";
import { SessionManager } from "@harness/session-manager";
import { SkillsService } from "@harness/skills";
import { SlashCommandRegistry } from "@harness/slash-commands";
import { WorkspaceCatalog } from "@harness/workspace-catalog";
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
  readonly defaultPresetId?: string;
  readonly defaultModelId?: string;
  readonly sessionListPageSize?: number;
}

interface AcpSessionEntry {
  readonly sessionId: string;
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
  private readonly sessionCatalog: SessionCatalog;
  private readonly sessionManager: SessionManager;
  private readonly presetRegistry: AgentPresetRegistry;
  private readonly llm: LlmService;
  private readonly mcp: McpService;

  private readonly entries = new Map<string, AcpSessionEntry>();
  private clientCapabilities: ClientCapabilities | undefined;
  private readonly agentInfo: Implementation;
  private readonly defaultPresetId: string | undefined;
  private readonly defaultModelId: string | undefined;
  private readonly pageSize: number;

  constructor(
    private readonly rootScope: Scope,
    options: AcpServerOptions = {},
  ) {
    this.workspaceCatalog = rootScope.get(WorkspaceCatalog);
    this.sessionCatalog = rootScope.get(SessionCatalog);
    this.sessionManager = rootScope.get(SessionManager);
    this.presetRegistry = rootScope.get(AgentPresetRegistry);
    this.llm = rootScope.get(LlmService);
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
      id: randomUUID(),
      name: basename(normalized) || normalized,
      folders: [normalized],
      instructions: "",
    };
    this.workspaceCatalog.host.items.push(created);
    return created;
  }

  private requireSessionScope(sessionId: string): {
    readonly scope: Scope;
    readonly chat: ChatSession;
    readonly summary: SessionSummary;
  } {
    const summary = this.sessionCatalog.get(sessionId);
    const scope = this.sessionManager.get(sessionId);
    if (!summary || !scope) {
      throw RequestError.invalidParams(undefined, `Unknown session: ${sessionId}`);
    }
    return { scope, chat: scope.get(ChatSession), summary };
  }

  private ensureEntry(sessionId: string, disposeMcp: () => void = () => {}): AcpSessionEntry {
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

  private configOptionsFor(summary: SessionSummary | undefined): SessionConfigOption[] {
    return buildSessionConfigOptions({
      models: this.llm.models,
      presetRegistry: this.presetRegistry,
      summary,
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

  async newSession(
    params: NewSessionRequest,
    client: AgentContext,
  ): Promise<NewSessionResponse> {
    const workspace = this.resolveOrCreateWorkspace(params.cwd);
    const presetId =
      this.defaultPresetId ??
      workspace.defaultPresetId ??
      this.presetRegistry.defaultId;
    const modelId = this.defaultModelId ?? this.llm.models[0]?.id;

    // Create as draft so session/set_mode can switch preset before the first prompt.
    const summary = this.sessionCatalog.create({
      workspaceId: workspace.id,
      presetId,
      modelId,
      draft: true,
    });
    const disposeMcp = mountAcpMcpServers(this.mcp, params.mcpServers, summary.id);
    const entry = this.ensureEntry(summary.id, disposeMcp);
    const { scope } = this.requireSessionScope(summary.id);
    this.emitAvailableCommands(entry, scope, client, workspace.folders[0]);

    return {
      sessionId: summary.id,
      modes: buildSessionModes(this.presetRegistry, summary.presetId) ?? null,
      configOptions: this.configOptionsFor(summary),
    };
  }

  async loadSession(
    params: LoadSessionRequest,
    client: AgentContext,
  ): Promise<LoadSessionResponse> {
    const { scope, chat, summary } = this.requireSessionScope(params.sessionId);
    const cwd = validateCwd(params.cwd);
    const ws = this.workspaceCatalog.resolve(summary.workspaceId);
    if (ws?.folders[0] && resolve(ws.folders[0]) !== cwd) {
      throw RequestError.invalidParams(
        undefined,
        `Session ${params.sessionId} belongs to ${ws.folders[0]}, not ${cwd}`,
      );
    }

    const prev = this.entries.get(params.sessionId);
    prev?.disposeMcp();
    const disposeMcp = mountAcpMcpServers(this.mcp, params.mcpServers, params.sessionId);
    const entry: AcpSessionEntry = {
      sessionId: params.sessionId,
      disposeMcp,
      tail: prev?.tail ?? Promise.resolve(),
      cancelled: false,
    };
    this.entries.set(params.sessionId, entry);

    await replaySessionHistory(chat, (update) =>
      this.enqueueUpdate(entry, client, update),
    );
    this.emitAvailableCommands(entry, scope, client, cwd);

    return {
      modes: buildSessionModes(this.presetRegistry, summary.presetId) ?? null,
      configOptions: this.configOptionsFor(summary),
    };
  }

  async resumeSession(
    params: ResumeSessionRequest,
    client: AgentContext,
  ): Promise<ResumeSessionResponse> {
    const { scope, summary } = this.requireSessionScope(params.sessionId);
    const cwd = validateCwd(params.cwd);
    const ws = this.workspaceCatalog.resolve(summary.workspaceId);
    if (ws?.folders[0] && resolve(ws.folders[0]) !== cwd) {
      throw RequestError.invalidParams(
        undefined,
        `Session ${params.sessionId} belongs to ${ws.folders[0]}, not ${cwd}`,
      );
    }

    const prev = this.entries.get(params.sessionId);
    prev?.disposeMcp();
    const disposeMcp = mountAcpMcpServers(this.mcp, params.mcpServers, params.sessionId);
    const entry: AcpSessionEntry = {
      sessionId: params.sessionId,
      disposeMcp,
      tail: prev?.tail ?? Promise.resolve(),
      cancelled: false,
    };
    this.entries.set(params.sessionId, entry);
    this.emitAvailableCommands(entry, scope, client, cwd);

    return {
      modes: buildSessionModes(this.presetRegistry, summary.presetId) ?? null,
      configOptions: this.configOptionsFor(summary),
    };
  }

  listSessions(params: ListSessionsRequest): ListSessionsResponse {
    const cwdFilter = params.cwd ? validateCwd(params.cwd) : undefined;
    const filtered = this.sessionCatalog.items.filter((item) => {
      if (item.draft || item.parentId) return false;
      if (!cwdFilter) return true;
      const ws = this.workspaceCatalog.resolve(item.workspaceId);
      return Boolean(ws?.folders[0] && resolve(ws.folders[0]) === cwdFilter);
    });

    const offset = params.cursor ? Number(params.cursor) : 0;
    if (!Number.isInteger(offset) || offset < 0) {
      throw RequestError.invalidParams(undefined, `Invalid cursor: ${params.cursor}`);
    }

    const slice = filtered.slice(offset, offset + this.pageSize);
    const nextOffset = offset + slice.length;
    const sessions: SessionInfo[] = slice.map((item) => {
      const ws = this.workspaceCatalog.resolve(item.workspaceId);
      return {
        sessionId: item.id,
        cwd: ws?.folders[0] ?? process.cwd(),
        title: item.title ?? null,
        updatedAt: new Date(item.updatedAt).toISOString(),
      };
    });

    return {
      sessions,
      nextCursor: nextOffset < filtered.length ? String(nextOffset) : null,
    };
  }

  async closeSession(params: { readonly sessionId: string }): Promise<Record<string, never>> {
    const entry = this.entries.get(params.sessionId);
    if (entry) {
      entry.cancelled = true;
      entry.activeAbort?.abort();
      entry.disposeMcp();
      this.entries.delete(params.sessionId);
    }
    this.sessionManager.get(params.sessionId)?.get(ChatSession).abort();
    return {};
  }

  async deleteSession(params: { readonly sessionId: string }): Promise<Record<string, never>> {
    await this.closeSession(params);
    this.sessionCatalog.remove(params.sessionId);
    return {};
  }

  async setMode(
    params: SetSessionModeRequest,
    client: AgentContext,
  ): Promise<SetSessionModeResponse> {
    const { chat, summary } = this.requireSessionScope(params.sessionId);
    if (!this.presetRegistry.presets.has(params.modeId)) {
      throw RequestError.invalidParams(undefined, `Unknown mode/preset: ${params.modeId}`);
    }
    if (summary.draft !== true && summary.presetId !== params.modeId) {
      throw RequestError.invalidParams(
        undefined,
        "Cannot change agent preset after the first turn has started",
      );
    }
    chat.configure({ presetId: params.modeId });
    const updated = this.sessionCatalog.get(params.sessionId);
    const entry = this.ensureEntry(params.sessionId);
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
    const { chat, summary } = this.requireSessionScope(params.sessionId);
    if (params.configId === "mode") {
      if (typeof params.value !== "string" || !this.presetRegistry.presets.has(params.value)) {
        throw RequestError.invalidParams(undefined, `Invalid mode value: ${String(params.value)}`);
      }
      if (summary.draft !== true && summary.presetId !== params.value) {
        throw RequestError.invalidParams(
          undefined,
          "Cannot change agent preset after the first turn has started",
        );
      }
      chat.configure({ presetId: params.value });
      const entry = this.ensureEntry(params.sessionId);
      await this.enqueueUpdate(entry, client, {
        sessionUpdate: "current_mode_update",
        currentModeId: params.value,
      });
    } else if (params.configId === "model") {
      if (typeof params.value !== "string" || !this.llm.models.some((m) => m.id === params.value)) {
        throw RequestError.invalidParams(undefined, `Unknown model: ${String(params.value)}`);
      }
      chat.configure({ modelId: params.value });
    } else if (params.configId === "thought_level") {
      if (typeof params.value !== "boolean" && typeof params.value !== "string") {
        throw RequestError.invalidParams(
          undefined,
          `Invalid thought_level value: ${String(params.value)}`,
        );
      }
      chat.configure({ reasoning: params.value });
    } else {
      throw RequestError.invalidParams(undefined, `Unknown config option: ${params.configId}`);
    }

    const updated = this.sessionCatalog.get(params.sessionId);
    const configOptions = this.configOptionsFor(updated);
    const entry = this.ensureEntry(params.sessionId);
    await this.enqueueUpdate(entry, client, {
      sessionUpdate: "config_option_update",
      configOptions,
    });
    return { configOptions };
  }

  async prompt(params: PromptRequest, client: AgentContext): Promise<PromptResponse> {
    const { scope, chat } = this.requireSessionScope(params.sessionId);
    const entry = this.ensureEntry(params.sessionId);
    entry.cancelled = false;

    const turnAbort = new AbortController();
    entry.activeAbort = turnAbort;
    const stopInteractions = startInteractionBridge({
      sessionId: params.sessionId,
      sessionScope: scope,
      client,
      capabilities: this.clientCapabilities,
      signal: turnAbort.signal,
    });

    const content = acpPromptToHarnessContent(params.prompt);
    chat.pending.items.push(UserMessage.create({ content }));

    const toolArgsById = new Map<string, string>();
    const toolNamesById = new Map<string, string>();
    let messageId = randomUUID();
    let streamError: string | undefined;

    try {
      for await (const event of chat.stream()) {
        if (event.type === "chunk") {
          const { chunk } = event;
          if (chunk.type === "text_delta") {
            await this.enqueueUpdate(entry, client, {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: chunk.delta },
              messageId,
            });
          } else if (chunk.type === "thinking_delta") {
            await this.enqueueUpdate(entry, client, {
              sessionUpdate: "agent_thought_chunk",
              content: { type: "text", text: chunk.delta },
              messageId,
            });
          } else if (chunk.type === "tool_call_start") {
            toolNamesById.set(chunk.id, chunk.name);
            toolArgsById.set(chunk.id, "");
            await this.enqueueUpdate(entry, client, {
              sessionUpdate: "tool_call",
              toolCallId: chunk.id,
              title: chunk.name,
              name: chunk.name,
              kind: inferToolKind(chunk.name),
              status: "in_progress",
            });
          } else if (chunk.type === "tool_call_delta") {
            const nextArgs = (toolArgsById.get(chunk.id) ?? "") + chunk.delta;
            toolArgsById.set(chunk.id, nextArgs);
            await this.enqueueUpdate(entry, client, {
              sessionUpdate: "tool_call_update",
              toolCallId: chunk.id,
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
      const modelId = this.sessionCatalog.get(params.sessionId)?.modelId;
      const model = this.llm.models.find((m) => m.id === modelId);
      if (contextSize && model) {
        let used = 0;
        for (const msg of chat.context.pending) {
          used += contextSize.sizeOf(msg);
        }
        if (used > 0) {
          await this.enqueueUpdate(entry, client, {
            sessionUpdate: "usage_update",
            used,
            size: model.contextWindow,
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

  cancel(params: { readonly sessionId: string }): void {
    const entry = this.entries.get(params.sessionId);
    if (entry) {
      entry.cancelled = true;
      entry.activeAbort?.abort();
    }
    this.sessionManager.get(params.sessionId)?.get(ChatSession).abort();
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
    .onRequest(methods.agent.session.load, ({ params, client }) => server.loadSession(params, client))
    .onRequest(methods.agent.session.resume, ({ params, client }) => server.resumeSession(params, client))
    .onRequest(methods.agent.session.list, ({ params }) => server.listSessions(params))
    .onRequest(methods.agent.session.close, ({ params }) => server.closeSession(params))
    .onRequest(methods.agent.session.delete, ({ params }) => server.deleteSession(params))
    .onRequest(methods.agent.session.setMode, ({ params, client }) => server.setMode(params, client))
    .onRequest(methods.agent.session.setConfigOption, ({ params, client }) =>
      server.setConfigOption(params, client),
    )
    .onRequest(methods.agent.session.prompt, ({ params, client }) => server.prompt(params, client))
    .onNotification(methods.agent.session.cancel, ({ params }) => {
      server.cancel(params);
    });
  return { app, server };
}

import { StopField } from "@harness/agent-loop";
import { AgentPreset, sessionPresetField } from "@harness/agent-preset";
import { brand } from "@harness/brand";
import { ChatControlService } from "@harness/chat-control";
import { Context } from "@harness/context";
import { CurrentScope, inject, onServiceInit, optionalInject } from "@harness/di";
import type { FsPath } from "@harness/fs";
import { AbortedErrorInfo, AssistantMessage, extractText, TextBlock, UserMessage } from "@harness/llm";
import type { ModelId } from "@harness/model";
import {
  type ModelOptionValue,
  sessionModelIdField,
  SessionModelOptionsField,
} from "@harness/model-selection";
import { ModuleLoaderService } from "@harness/module-loader";
import { SessionDigestService, SessionDigestStore } from "@harness/session-digest";
import {
  SessionOriginField,
  sessionCreatedAtField,
  sessionWorkspaceIdField,
} from "@harness/session-digest/types";
import { SessionManager, type SessionId } from "@harness/session-manager";
import { sessionTitleField, sessionTitleSourceField } from "@harness/session-title/types";
import { SubagentOrigin } from "./types.ts";

export { AgentMailMessage, SubagentOrigin } from "./types.ts";

export interface Subagent {
  readonly id: SessionId;
  readonly name: string;
}

export interface CreateSubagentOptions {
  readonly name?: string;
  readonly description?: string;
  readonly fork?: boolean;
  readonly modelId?: ModelId;
  readonly reasoning?: ModelOptionValue;
  readonly preset?: AgentPreset | FsPath;
}

export class SubagentService {
  private readonly scope = inject(CurrentScope);
  private readonly sessions = inject(SessionManager);
  private readonly digestStore = optionalInject(SessionDigestStore);
  private readonly moduleLoader = optionalInject(ModuleLoaderService);
  private readonly sessionId =
    optionalInject(SessionDigestService)?.id ?? brand<SessionId>(this.scope.id);
  private _parentId: SessionId | undefined;
  private _name: string | undefined;
  private _description: string | undefined;

  get parentId(): SessionId | undefined {
    return this._parentId;
  }

  get name(): string | undefined {
    return this._name;
  }

  get description(): string | undefined {
    return this._description;
  }

  constructor() {
    onServiceInit(() => {
      const session = this.sessions.sessions.get(this.sessionId);
      const origin = this.digestStore?.digests.get(this.sessionId)?.get(SessionOriginField);
      if (origin instanceof SubagentOrigin) {
        this._parentId = session?.parentId;
        this._name = origin.name;
        this._description = origin.description;
      }
    });
  }

  get(name: string): Subagent | undefined {
    for (const session of this.sessions.sessions.values()) {
      if (session.parentId !== this.sessionId) continue;
      const origin = this.digestStore?.digests.get(session.id)?.get(SessionOriginField);
      if (origin instanceof SubagentOrigin && origin.name === name) {
        return this.resolve(session.id, name);
      }
    }
  }

  async create({
    name,
    description,
    fork,
    modelId,
    reasoning,
    preset: presetOption,
  }: CreateSubagentOptions = {}): Promise<Subagent> {
    const source = this.sessions.sessions.get(this.sessionId);
    if (!source) throw new Error("Source conversation no longer exists.");
    let agentName = name;
    for (let index = 1; agentName === undefined; index++) {
      if (!this.get(`agent-${index}`)) agentName = `agent-${index}`;
    }
    if (this.get(agentName)) throw new Error(`agent '${agentName}' already exists`);

    const sourceDigest = this.digestStore?.digests.get(this.sessionId);
    const origin = SubagentOrigin.create({ name: agentName, description });
    const model = modelId ?? sourceDigest?.get(sessionModelIdField);
    const inherited = sourceDigest?.get(SessionModelOptionsField);
    const modelOptions =
      reasoning === undefined
        ? inherited
        : { ...inherited, reasoning };
    const preset =
      presetOption === undefined
        ? sourceDigest?.get(sessionPresetField)
        : presetOption instanceof AgentPreset
          ? presetOption
          : await this.loadPreset(presetOption);
    const id = brand<SessionId>(crypto.randomUUID());
    const digest = this.digestStore?.get(id);
    const workspaceId = sourceDigest?.get(sessionWorkspaceIdField);
    if (digest) {
      if (workspaceId !== undefined) digest.set(sessionWorkspaceIdField, workspaceId);
      digest.set(sessionCreatedAtField, Date.now());
      if (model !== undefined) digest.set(sessionModelIdField, model);
      if (preset !== undefined) digest.set(sessionPresetField, preset);
      digest.set(SessionOriginField, origin);
      if (modelOptions !== undefined) digest.set(SessionModelOptionsField, modelOptions);
      // A title keeps the session from generating one.
      digest.set(sessionTitleField, agentName);
      digest.set(sessionTitleSourceField, "custom");
    }
    if (fork) {
      const parentContext = this.sessions.sessions.get(this.sessionId)?.scope.get(Context);
      await parentContext?.clone(undefined, `session:${id}`);
    }
    await this.sessions.create({
      id,
      parentId: this.sessionId,
    });
    return this.resolve(id, agentName);
  }

  async send(agent: Subagent, prompt: string, signal?: AbortSignal): Promise<string> {
    const scope = this.sessions.sessions.get(agent.id)?.scope;
    const chatControl = scope?.get(ChatControlService);
    const context = scope?.get(Context);
    if (!chatControl || !context) throw new Error(`agent '${agent.name}' has no session`);
    if (chatControl.isRunning.value) throw new Error(`agent '${agent.name}' is already running`);
    signal?.throwIfAborted();
    const input = UserMessage.create({ content: [TextBlock.create({ text: prompt })] });
    const onAbort = () => chatControl.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    let failure: string | undefined;
    try {
      const idle = chatControl.waitForIdle(signal);
      context.pending.push(input);
      chatControl.resume();
      await idle;
      const stop = context.state.get(StopField);
      if (stop !== undefined && !(stop instanceof AbortedErrorInfo) && stop.message) {
        failure = stop.message;
      }
    } finally {
      signal?.removeEventListener("abort", onAbort);
      // An input returned by an aborted or failed run must not leak into the next turn.
      const index = context.pending.findIndex(({ id }) => id === input.id);
      if (index !== -1) context.pending.splice(index, 1);
    }
    signal?.throwIfAborted();
    if (failure !== undefined) throw new Error(failure);
    return extractReplyText(context, input.id);
  }

  private async loadPreset(path: FsPath): Promise<AgentPreset> {
    if (!this.moduleLoader) {
      throw new Error("ModuleLoaderService is required to load a preset from FsPath.");
    }
    const mod = await this.moduleLoader.load<{ readonly default?: unknown }>(path);
    if (!(mod?.default instanceof AgentPreset)) {
      throw new Error(`Preset module '${path.display}' must default-export an AgentPreset instance.`);
    }
    return Object.assign(mod.default, { modulePath: path });
  }

  private resolve(id: SessionId, name: string): Subagent {
    if (!this.sessions.sessions.get(id)?.scope) throw new Error(`agent '${name}' has no session`);
    return { id, name };
  }
}

async function extractReplyText(context: Context, inputId: string): Promise<string> {
  let reply: string | undefined;
  for (let i = context.pending.length - 1; i >= 0; i--) {
    const message = context.pending[i]!;
    if (message.id === inputId) return reply ?? "";
    if (reply === undefined && message instanceof AssistantMessage) {
      reply = extractText(message.content);
    }
  }
  for await (const { message } of context.readBackward()) {
    if (message.id === inputId) return reply ?? "";
    if (reply === undefined && message instanceof AssistantMessage) {
      reply = extractText(message.content);
    }
  }
  return "";
}

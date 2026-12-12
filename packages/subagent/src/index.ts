import { brand } from "@harness/brand";
import { ChatControlService } from "@harness/chat-control";
import { ChatTranscriptService } from "@harness/chat-transcript";
import { Context } from "@harness/context";
import { CurrentScope, inject, onServiceInit, optionalInject } from "@harness/di";
import { AssistantMessage, extractText, TextBlock, UserMessage, type Message } from "@harness/llm";
import type { ModelId } from "@harness/model";
import { sessionPresetIdField } from "@harness/agent-preset";
import {
  type ModelOptionValue,
  sessionModelIdField,
  SessionModelOptionsField,
} from "@harness/model-selection";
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
}

export class SubagentService {
  private readonly scope = inject(CurrentScope);
  private readonly sessions = inject(SessionManager);
  private readonly digestStore = optionalInject(SessionDigestStore);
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
      reasoning === undefined || model === undefined
        ? inherited
        : { ...inherited, [model]: { ...inherited?.[model], reasoning } };
    const presetId = sourceDigest?.get(sessionPresetIdField);
    const id = brand<SessionId>(crypto.randomUUID());
    const digest = this.digestStore?.get(id);
    const workspaceId = sourceDigest?.get(sessionWorkspaceIdField);
    if (digest) {
      if (workspaceId !== undefined) digest.set(sessionWorkspaceIdField, workspaceId);
      digest.set(sessionCreatedAtField, Date.now());
      if (model !== undefined) digest.set(sessionModelIdField, model);
      if (presetId !== undefined) digest.set(sessionPresetIdField, presetId);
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
    const transcript = scope?.get(ChatTranscriptService);
    const context = scope?.get(Context);
    if (!chatControl || !transcript || !context) throw new Error(`agent '${agent.name}' has no session`);
    if (chatControl.isRunning.value)
      throw new Error(`agent '${agent.name}' is already running`);
    const input = UserMessage.create({ content: [TextBlock.create({ text: prompt })] });
    const onAbort = () => chatControl.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    let failure: string | undefined;
    try {
      context.pending.messages.push(input);
      for await (const event of transcript.subscribe()) {
        if (event.type === "run_end") break;
        if (event.type === "error") failure = event.message;
      }
    } finally {
      signal?.removeEventListener("abort", onAbort);
      // An input returned by an aborted or failed run must not leak into the next turn.
      const index = context.pending.messages.findIndex(({ id }) => id === input.id);
      if (index !== -1) context.pending.messages.splice(index, 1);
    }
    signal?.throwIfAborted();
    if (failure !== undefined) throw new Error(failure);
    return extractReplyText(context, input.id);
  }

  private resolve(id: SessionId, name: string): Subagent {
    if (!this.sessions.sessions.get(id)?.scope) throw new Error(`agent '${name}' has no session`);
    return { id, name };
  }
}

async function extractReplyText(context: Context, inputId: string): Promise<string> {
  let reply: string | undefined;
  const reachedInput = (messages: readonly Message[]): boolean => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i]!;
      if (message.id === inputId) return true;
      if (reply === undefined && message instanceof AssistantMessage) {
        reply = extractText(message.content);
      }
    }
    return false;
  };

  if (reachedInput(context.pending.messages)) return reply ?? "";
  for await (const { messages } of context.readBackward()) {
    if (reachedInput(messages)) return reply ?? "";
  }
  return "";
}

import { ChatSession } from "@harness/chat-session";
import type { Context } from "@harness/context";
import { createDescriptor, inject, useServices } from "@harness/di";
import { AssistantMessage, extractText, TextBlock, UserMessage, type Message } from "@harness/llm";
import { SessionCatalog, SessionMeta, SessionOriginField } from "@harness/session-catalog";
import { SessionManager } from "@harness/session-manager";
import { deserializeValue } from "@harness/variants";
import { ChatReasoningField } from "@harness/chat-session/types";
import { SubagentOrigin } from "./types.ts";

export { AgentMailMessage, SubagentOrigin } from "./types.ts";

export interface Subagent {
  readonly id: string;
  readonly name: string;
  readonly chat: ChatSession;
}

export interface CreateSubagentOptions {
  readonly name?: string;
  readonly description?: string;
  readonly fork?: boolean;
  readonly modelId?: string;
  readonly reasoning?: ChatReasoning;
}

// Call after useChatSessions().
export function useSubagents(): void {
  inject(SessionManager).useSessionSetup(({ id }) => {
    useServices([createDescriptor(SubagentService, id)]);
  });
}

// Subagents of one session are its child sessions.
export class SubagentService {
  private readonly chat = inject(ChatSession);
  private readonly catalog = inject(SessionCatalog);
  private readonly sessions = inject(SessionManager);
  private readonly sessionId: string;
  // The parent when this session is itself a subagent.
  readonly parentId: string | undefined;
  readonly name: string | undefined;
  readonly description: string | undefined;

  constructor(sessionId: string) {
    this.sessionId = sessionId;
    const summary = this.catalog.get(sessionId);
    const origin = SessionMeta.deserialize(summary?.meta, deserializeValue).get(SessionOriginField);
    if (origin instanceof SubagentOrigin) {
      this.parentId = summary?.parentId;
      this.name = origin.name;
      this.description = origin.description;
    }
  }

  get(name: string): Subagent | undefined {
    for (const item of this.catalog.items) {
      if (item.parentId !== this.sessionId) continue;
      const origin = SessionMeta.deserialize(item.meta, deserializeValue).get(SessionOriginField);
      if (origin instanceof SubagentOrigin && origin.name === name) {
        return this.resolve(item.id, name);
      }
    }
  }

  async create({ name, description, fork, modelId, reasoning }: CreateSubagentOptions = {}): Promise<Subagent> {
    const source = this.catalog.get(this.sessionId);
    if (!source) throw new Error("Source conversation no longer exists.");
    let agentName = name;
    for (let index = 1; agentName === undefined; index++) {
      if (!this.get(`agent-${index}`)) agentName = `agent-${index}`;
    }
    if (this.get(agentName)) throw new Error(`agent '${agentName}' already exists`);

    const id = crypto.randomUUID();
    if (fork) await this.chat.context.fork({ id });
    const origin = SubagentOrigin.create({ name: agentName, description });
    const model = modelId ?? source.modelId;
    const inherited = SessionMeta.deserialize(source.meta).get(ChatReasoningField);
    const choices = reasoning === undefined || model === undefined
      ? inherited
      : { ...inherited, [model]: reasoning };
    const meta = new SessionMeta().set(SessionOriginField, origin);
    if (choices !== undefined) meta.set(ChatReasoningField, choices);
    this.catalog.create({
      id,
      workspaceId: source.workspaceId,
      parentId: this.sessionId,
      modelId: model,
      presetId: source.presetId,
      meta: SessionMeta.serialize(meta),
    });
    // A title keeps the session from generating one.
    this.catalog.rename(id, agentName);
    return this.resolve(id, agentName);
  }

  // Runs one turn and returns the agent's last reply to it.
  async send(agent: Subagent, prompt: string, signal?: AbortSignal): Promise<string> {
    const { chat } = agent;
    if (chat.status.value.runId !== null) throw new Error(`agent '${agent.name}' is already running`);
    const input = UserMessage.create({ content: [TextBlock.create({ text: prompt })] });
    chat.pending.items.push(input);
    const onAbort = () => chat.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    let failure: string | undefined;
    try {
      for await (const event of chat.stream()) {
        if (event.type === "error") failure = event.message;
      }
    } finally {
      signal?.removeEventListener("abort", onAbort);
      // An input returned by an aborted or failed run must not leak into the next turn.
      const index = chat.pending.items.findIndex(({ id }) => id === input.id);
      if (index !== -1) chat.pending.items.splice(index, 1);
    }
    signal?.throwIfAborted();
    if (failure !== undefined) throw new Error(failure);
    return extractReplyText(chat.context, input.id);
  }

  private resolve(id: string, name: string): Subagent {
    const scope = this.sessions.get(id);
    if (!scope) throw new Error(`agent '${name}' has no session`);
    return { id, name, chat: scope.get(ChatSession) };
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

  if (reachedInput(context.pending)) return reply ?? "";
  for await (const { messages } of context.readBackward()) {
    if (reachedInput(messages)) return reply ?? "";
  }
  return "";
}

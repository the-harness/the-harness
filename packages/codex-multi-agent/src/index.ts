import { AgentLoop, RunStopMessage, SupplementaryField } from "@harness/agent-loop";
import { ChatSession } from "@harness/chat-session";
import { Context } from "@harness/context";
import { inject, optionalInject } from "@harness/di";
import {
  AssistantMessage,
  DeveloperMessage,
  extractText,
  LlmService,
  MessageMeta,
  TextBlock,
  ToolCallBlock,
  ToolResultMessage,
  UserMessage,
  type Message,
} from "@harness/llm";
import { SessionCatalog } from "@harness/session-catalog";
import { SessionManager } from "@harness/session-manager";
import { AgentMailMessage, SubagentService } from "@harness/subagent";
import { functionTool, ToolCallService } from "@harness/tool-call";
import { watch } from "reactivity";
import { z } from "zod";
import * as text from "./instructions.ts";

export type CodexAgentStatus =
  | "pending_init"
  | "running"
  | "interrupted"
  | "not_found"
  | { readonly completed: string | null }
  | { readonly errored: string };

// Upstream defaults of features.multi_agent_v2; the root counts toward the concurrency slots.
const MAX_CONCURRENT_THREADS = 4;
const WAIT_MIN_MS = 10_000;
const WAIT_DEFAULT_MS = 30_000;
const WAIT_MAX_MS = 3_600_000;
const MAX_MODEL_OVERRIDES = 16;

const RoleField = MessageMeta.defineField("core:codex-multi-agent:role", z.string());

// Whether the current session is a subagent, for tools upstream withholds from subagents.
export function isCodexSubagent(): boolean {
  return optionalInject(SubagentService)?.parentId !== undefined;
}

// Codex's MultiAgentV2 collaboration tools; call in the agent setup of a session that provides SubagentService.
export function useCodexMultiAgent(): void {
  const context = inject(Context);
  const loop = inject(AgentLoop);
  const chat = inject(ChatSession);
  const subagents = inject(SubagentService);
  const catalog = inject(SessionCatalog);
  const sessions = inject(SessionManager);
  const llm = inject(LlmService);
  const sessionId = context.id;

  const agentOf = (id: string) => sessions.get(id)?.get(SubagentService);
  const chatOf = (id: string) => sessions.get(id)?.get(ChatSession);
  const children = (id: string) =>
    catalog.items.filter((item) => item.parentId === id && agentOf(item.id)?.parentId === id).map(({ id }) => id);
  const descendants = (id: string): string[] => children(id).flatMap((child) => [child, ...descendants(child)]);
  const rootOf = (id: string): string => {
    const parent = agentOf(id)?.parentId;
    return parent === undefined ? id : rootOf(parent);
  };
  const pathOf = (id: string): string => {
    const agent = agentOf(id);
    return agent?.parentId === undefined ? "/root" : `${pathOf(agent.parentId)}/${agent.name}`;
  };
  const isRunning = (id: string) => chatOf(id)?.status.value.runId != null;
  const root = () => rootOf(sessionId);

  const resolve = (target: string): string => {
    const value = target.trim();
    const tree = [root(), ...descendants(root())];
    if (tree.includes(value)) return value;
    const absolute = value === "/root" || value.startsWith("/root/");
    let current = absolute ? root() : sessionId;
    const segments = (absolute ? value.slice("/root".length) : value).split("/").filter(Boolean);
    if (!absolute && segments.length === 0) throw new Error(`agent \`${target}\` not found`);
    for (const segment of segments) {
      const next = children(current).find((id) => agentOf(id)?.name === segment);
      if (next === undefined) throw new Error(`agent \`${target}\` not found`);
      current = next;
    }
    return current;
  };

  const reserveSlot = () => {
    if (descendants(root()).filter(isRunning).length >= MAX_CONCURRENT_THREADS - 1) {
      throw new Error("agent thread limit reached");
    }
  };

  const mail = (kind: string, recipient: string, payload: string) =>
    AgentMailMessage.create({
      kind,
      sender: pathOf(sessionId),
      recipient,
      content: [TextBlock.create({ text: payload })],
    });

  const ownPath = () => pathOf(sessionId);
  const unreadMail = () =>
    context.pending.filter((message) => message instanceof AgentMailMessage && message.recipient === ownPath()).length;
  let seenMail = unreadMail();

  // A fresh session gets its role before its first input; others fall back to the request below.
  if (context.batchCount === 0 && !context.pending.some((message) => message.meta.get(RoleField) === sessionId)) {
    context.pending.push(...roleMessages(sessionId, subagents.parentId === undefined));
  }

  // A subagent's turn reports to its parent like upstream's final-status notification.
  chat.hooks.runEnd.use((end, next) => {
    next();
    const parent = subagents.parentId;
    if (parent === undefined || end.stopReason === "aborted") return;
    const payload = end.stopReason === "error" ? text.erroredPayload(end.error ?? "") : (end.reply ?? "");
    chatOf(parent)?.append(mail("FINAL_ANSWER", pathOf(parent), payload));
  });

  // Mail alone is not model input to LlmService, so it starts a request on its own here.
  loop.hooks.shouldSend.use((input, next) => {
    if (next(input)) return true;
    const unresolved = new Set<string>();
    let mail = false;
    for (const message of context.pending) {
      if (message instanceof AssistantMessage) {
        mail = false;
        for (const block of message.content) if (block instanceof ToolCallBlock) unresolved.add(block.id);
      } else if (message instanceof ToolResultMessage) {
        unresolved.delete(message.toolCallId);
      } else if (message instanceof AgentMailMessage) {
        mail = true;
      }
    }
    return mail && unresolved.size === 0;
  });

  loop.hooks.transformContext.use(async (input, next) => {
    const payload = await next(input);
    seenMail = unreadMail();
    const messages: Message[] = [];
    // Mail that arrived while tools ran must not split a tool call from its results.
    const deferred: Message[] = [];
    const open = new Set<string>();
    let seeded = false;
    for (const message of payload.messages) {
      const role = message.meta.get(RoleField);
      // Role instructions inherited through a fork belong to an ancestor.
      if (role !== undefined && role !== sessionId) continue;
      if (role === sessionId) seeded = true;
      if (message instanceof AgentMailMessage) {
        (open.size > 0 ? deferred : messages).push(toAssistant(message));
        continue;
      }
      if (message instanceof AssistantMessage) {
        for (const block of message.content) if (block instanceof ToolCallBlock) open.add(block.id);
      }
      messages.push(message);
      if (message instanceof ToolResultMessage) {
        open.delete(message.toolCallId);
        if (open.size === 0) messages.push(...deferred.splice(0));
      }
    }
    messages.push(...deferred);
    if (!seeded) {
      const instructions = roleMessages(sessionId, subagents.parentId === undefined);
      context.pending.push(...instructions);
      messages.push(...instructions);
    }
    return { ...payload, messages };
  });

  const toolCall = inject(ToolCallService);
  const json = (value: unknown) => [TextBlock.create({ text: JSON.stringify(value) })];
  const empty = () => [TextBlock.create({ text: "" })];

  toolCall.useTool(functionTool({
    name: "spawn_agent",
    description: text.spawnAgentDescription(describeModels(llm)),
    parameters: z.object({
      task_name: z.string().describe("Task name for the new agent. Use lowercase letters, digits, and underscores."),
      message: z.string().describe("Initial plain-text task for the new agent."),
      fork_turns: z.string().optional().describe(
        "Parent history to inherit. Defaults to `all`; use `none` to start without parent history. Only `all` and `none` are supported.",
      ),
      model: z.string().optional().describe(
        "Model override for the new agent. Omit unless an explicit override is needed.",
      ),
      reasoning_effort: z.string().optional().describe(
        "Reasoning effort override for the new agent. Omit to inherit the parent effort.",
      ),
    }),
    async execute({ task_name, message, fork_turns, model, reasoning_effort }, { callId }) {
      const fork = fork_turns === undefined || fork_turns === "all" || /^\d+$/.test(fork_turns);
      if (!fork && fork_turns !== "none") throw new Error("fork_turns must be `none` or `all`");
      if (!/^[a-z0-9_]+$/.test(task_name) || task_name === "root") {
        throw new Error("task_name must use only lowercase letters, digits, and underscores");
      }
      const path = `${ownPath()}/${task_name}`;
      if (subagents.get(task_name)) throw new Error(`agent path \`${path}\` already exists`);
      const modelId = model ?? catalog.get(sessionId)?.modelId;
      const info = llm.models.find(({ id }) => id === modelId);
      if (model !== undefined && info === undefined) {
        throw new Error(`Unknown model \`${model}\` for spawn_agent. Available models: ${llm.models.map(({ id }) => id).join(", ")}`);
      }
      if (reasoning_effort !== undefined) {
        const efforts = Array.isArray(info?.reasoning) ? info.reasoning : [];
        if (!efforts.includes(reasoning_effort)) {
          throw new Error(
            `Reasoning effort \`${reasoning_effort}\` is not supported for model \`${modelId}\`. Supported reasoning efforts: ${efforts.join(", ")}`,
          );
        }
      }
      reserveSlot();
      const agent = await subagents.create({ name: task_name, fork, modelId: model, reasoning: reasoning_effort });
      if (fork) {
        agent.chat.append(ToolResultMessage.create({
          toolCallId: callId,
          toolName: "spawn_agent",
          content: json({ task_name: path }),
        }));
        agent.chat.append(DeveloperMessage.create({
          content: [TextBlock.create({ text: text.FORKED_CHILD_PREFIX })],
          meta: new MessageMeta().set(SupplementaryField, true),
        }));
        for (const message of roleMessages(agent.id, false)) agent.chat.append(message);
      }
      agent.chat.append(mail("NEW_TASK", path, message), { trigger: true });
      return json({ task_name: path });
    },
  }));

  toolCall.useTool(functionTool({
    name: "send_message",
    description: text.SEND_MESSAGE_DESCRIPTION,
    parameters: z.object({
      target: z.string().describe("Relative or canonical task name to message (from spawn_agent)."),
      message: z.string().describe("Message text to queue on the target agent."),
    }),
    execute({ target, message }) {
      const id = resolve(target);
      chatOf(id)?.append(mail("MESSAGE", pathOf(id), message));
      return empty();
    },
  }));

  toolCall.useTool(functionTool({
    name: "followup_task",
    description: text.FOLLOWUP_TASK_DESCRIPTION,
    parameters: z.object({
      target: z.string().describe("Agent id or canonical task name to send a follow-up task to (from spawn_agent)."),
      message: z.string().describe("Message text to send to the target agent."),
    }),
    execute({ target, message }) {
      const id = resolve(target);
      if (id === root()) throw new Error("Follow-up tasks can't target the root agent");
      if (!isRunning(id)) reserveSlot();
      chatOf(id)?.append(mail("NEW_TASK", pathOf(id), message), { trigger: true });
      return empty();
    },
  }));

  toolCall.useTool(functionTool({
    name: "wait_agent",
    description: text.WAIT_AGENT_DESCRIPTION,
    parameters: z.object({
      timeout_ms: z.number().optional().describe("Timeout in milliseconds. Defaults to 30000, min 10000, max 3600000."),
    }),
    async execute({ timeout_ms }, { abortSignal: signal, acceptRelease }) {
      if (timeout_ms !== undefined && timeout_ms > WAIT_MAX_MS) {
        throw new Error(`timeout_ms must be at most ${WAIT_MAX_MS}`);
      }
      const requested = timeout_ms ?? WAIT_DEFAULT_MS;
      const timeout = Math.max(requested, WAIT_MIN_MS);
      const steerSignal = acceptRelease();
      const outcome = await waitFor(timeout, signal, () => {
        if (unreadMail() > seenMail) return "mail";
        if (chat.pending.items.length > 0 || steerSignal.aborted) return "input";
        return undefined;
      }, steerSignal);
      const messages = { mail: "Wait completed.", input: "Wait interrupted by new input.", timeout: "Wait timed out." };
      const clamped = requested < WAIT_MIN_MS
        ? `\n\nRequested timeout of ${requested}ms was clamped to the minimum of ${WAIT_MIN_MS}ms.`
        : "";
      return json({ message: messages[outcome] + clamped, timed_out: outcome === "timeout" });
    },
  }));

  toolCall.useTool(functionTool({
    name: "interrupt_agent",
    description: text.INTERRUPT_AGENT_DESCRIPTION,
    parameters: z.object({
      target: z.string().describe("Agent id or canonical task name to interrupt (from spawn_agent)."),
    }),
    async execute({ target }) {
      const id = resolve(target);
      if (id === root()) throw new Error("root is not a spawned agent");
      if (id === sessionId) {
        throw new Error("an agent cannot interrupt itself; return your result and let the parent interrupt you if needed");
      }
      const previous = await statusOf(id);
      chatOf(id)?.abort();
      return json({ previous_status: previous });
    },
  }));

  toolCall.useTool(functionTool({
    name: "list_agents",
    description: text.LIST_AGENTS_DESCRIPTION,
    parameters: z.object({
      path_prefix: z.string().optional().describe(
        "Task-path prefix filter without a trailing slash. Omit to list all live agents.",
      ),
    }),
    async execute({ path_prefix }) {
      const agents = [];
      for (const id of [root(), ...descendants(root())]) {
        const path = pathOf(id);
        if (path_prefix !== undefined && path !== path_prefix && !path.startsWith(`${path_prefix}/`)) continue;
        agents.push({ agent_name: path, agent_status: await statusOf(id) });
      }
      return json({ agents });
    },
  }));

  async function statusOf(id: string): Promise<CodexAgentStatus> {
    const target = chatOf(id);
    if (target === undefined) return "not_found";
    if (target.status.value.runId !== null) return "running";
    if (catalog.get(id)?.draft) return "pending_init";
    let stop: RunStopMessage | undefined;
    for await (const message of backward(target.context)) {
      if (stop === undefined) {
        if (message instanceof RunStopMessage) stop = message;
        continue;
      }
      if (stop.stopReason !== "completed" && stop.stopReason !== "max_tokens") break;
      if (message instanceof AssistantMessage && extractText(message.content).trim()) {
        return { completed: extractText(message.content) };
      }
      if (message instanceof UserMessage || message instanceof AgentMailMessage) break;
    }
    if (stop === undefined) return "pending_init";
    if (stop.stopReason === "aborted") return "interrupted";
    if (stop.stopReason === "error") return { errored: stop.message ?? "" };
    return { completed: null };
  }
}

function roleMessages(sessionId: string, root: boolean): DeveloperMessage[] {
  return [text.roleInstructions(root, MAX_CONCURRENT_THREADS), text.modeInstructions()].map((body) =>
    DeveloperMessage.create({
      content: [TextBlock.create({ text: body })],
      meta: new MessageMeta().set(SupplementaryField, true).set(RoleField, sessionId),
    }),
  );
}

// Upstream renders inter-agent mail as assistant messages in the analysis channel.
function toAssistant(message: AgentMailMessage): AssistantMessage {
  return AssistantMessage.create({
    id: message.id,
    provider: "harness",
    model: "inter-agent",
    content: [TextBlock.create({
      text: text.envelope(message.kind, message.recipient, message.sender, extractText(message.content)),
    })],
  });
}

function describeModels(llm: LlmService): string {
  const models = llm.models.slice(0, MAX_MODEL_OVERRIDES);
  if (models.length === 0) return "No picker-visible model overrides are currently loaded.";
  const lines = models.map((model) => {
    const efforts = Array.isArray(model.reasoning)
      ? model.reasoning.map((effort) => (effort === model.defaultReasoning ? `${effort} (default)` : effort))
      : [];
    return `- \`${model.id}\`: ${model.name}${efforts.length > 0 ? ` Reasoning efforts: ${efforts.join(", ")}.` : ""}`;
  });
  return `Available model overrides (optional; inherited parent model is preferred):\n${lines.join("\n")}`;
}

async function* backward(context: Context): AsyncIterable<Message> {
  for (let index = context.pending.length - 1; index >= 0; index--) yield context.pending[index]!;
  for await (const { messages } of context.readBackward()) {
    for (let index = messages.length - 1; index >= 0; index--) yield messages[index]!;
  }
}

function waitFor<T extends string>(
  timeout: number,
  signal: AbortSignal,
  check: () => T | undefined,
  steerSignal?: AbortSignal,
): Promise<T | "timeout"> {
  signal.throwIfAborted();
  const ready = check();
  if (ready !== undefined) return Promise.resolve(ready);
  return new Promise((resolve, reject) => {
    const finish = (settle: () => void) => {
      stop();
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      steerSignal?.removeEventListener("abort", onSteer);
      settle();
    };
    const stop = watch(check, (value) => {
      if (value !== undefined) finish(() => resolve(value));
    });
    const timer = setTimeout(() => finish(() => resolve("timeout")), timeout);
    const onAbort = () => finish(() => reject(signal.reason));
    const onSteer = () => {
      const value = check();
      if (value !== undefined) finish(() => resolve(value));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    steerSignal?.addEventListener("abort", onSteer, { once: true });
  });
}

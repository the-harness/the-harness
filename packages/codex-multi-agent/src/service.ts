import { StopField } from "@harness/agent-loop";
import { brand } from "@harness/brand";
import { ChatControlService } from "@harness/chat-control";
import { Context } from "@harness/context";
import { inject, onServiceInit, optionalInject } from "@harness/di";
import {
  AbortedErrorInfo,
  AssistantMessage,
  DeveloperMessage,
  extractText,
  MessageMeta,
  TextBlock,
  ToolCallBlock,
  ToolResultMessage,
  UserMessage,
  type Message,
  type ToolCallId,
} from "@harness/llm";
import { ModelProviderManager } from "@harness/model-provider";
import { ReasoningCapabilityField, sessionModelIdField } from "@harness/model-selection";
import { SessionCommunication } from "@harness/session-communication";
import { SessionDigestService, SessionDigestStore } from "@harness/session-digest";
import { sessionParentIdField } from "@harness/session-digest/types";
import { SessionDraftService } from "@harness/session-draft";
import { SessionManager } from "@harness/session-manager";
import { SessionRuntimeManager } from "@harness/session-runtime";
import type { SessionId } from "@harness/session-manager/types";
import { AgentMailMessage, SubagentService } from "@harness/subagent";
import { watch } from "reactivity";
import { z } from "zod";
import * as text from "./instructions.ts";

export type CodexAgentStatus =
  | "pending_init"
  | "running"
  | "interrupted"
  | "shutdown"
  | "not_found"
  | { readonly completed: string | null }
  | { readonly errored: string };

// Upstream defaults of features.multi_agent_v2; the root counts toward the concurrency slots.
const MAX_CONCURRENT_THREADS = 4;
const WAIT_MIN_MS = 10_000;
const WAIT_DEFAULT_MS = 30_000;
const WAIT_MAX_MS = 3_600_000;
const MAX_MODEL_OVERRIDES = 16;

export const RoleField = MessageMeta.defineField("core:codex-multi-agent:role", z.string());
const BUILTIN_ROLES = new Set(["default", "explorer", "worker"]);
const shutdownAgents = new Set<SessionId>();

// Whether the current session is a subagent, for tools upstream withholds from subagents.
export function isCodexSubagent(): boolean {
  return optionalInject(SubagentService)?.parentId !== undefined;
}

export class CodexMultiAgentService {
  private readonly context = inject(Context);
  private readonly subagents = inject(SubagentService);
  private readonly sessions = inject(SessionManager);
  private readonly runtimes = optionalInject(SessionRuntimeManager);
  private readonly communication = inject(SessionCommunication);
  private readonly llm = inject(ModelProviderManager);
  private readonly digest = optionalInject(SessionDigestService);
  private readonly digests = optionalInject(SessionDigestStore);
  private readonly drafts = optionalInject(SessionDraftService);
  private seenMail = 0;

  constructor() {
    onServiceInit(() => {
      this.seenMail = this.unreadMail();
    });
  }

  get sessionId(): SessionId {
    return this.digest?.id ?? brand<SessionId>(this.context.id);
  }

  private agentOf(id: SessionId) {
    return this.runtimes?.scopeOf(id)?.getOptional(SubagentService);
  }

  private contextOf(id: SessionId) {
    return this.runtimes?.scopeOf(id)?.getOptional(Context);
  }

  private chatControlOf(id: SessionId) {
    return this.runtimes?.scopeOf(id)?.getOptional(ChatControlService);
  }

  private parentOf(id: SessionId): SessionId | undefined {
    return this.digests?.digests.get(id)?.get(sessionParentIdField);
  }

  private children(id: SessionId): SessionId[] {
    if (!this.digests) return [];
    const result: SessionId[] = [];
    for (const [childId, digest] of this.digests.digests) {
      if (digest.get(sessionParentIdField) === id) result.push(childId);
    }
    return result;
  }

  private descendants(id: SessionId): SessionId[] {
    return this.children(id).flatMap((child) => [child, ...this.descendants(child)]);
  }

  private rootOf(id: SessionId): SessionId {
    const parent = this.parentOf(id);
    return parent === undefined ? id : this.rootOf(parent);
  }

  private pathOf(id: SessionId): string {
    const parent = this.parentOf(id);
    return parent === undefined
      ? "/root"
      : `${this.pathOf(parent)}/${this.agentOf(id)?.name ?? id}`;
  }

  private isRunning(id: SessionId): boolean {
    return this.chatControlOf(id)?.isRunning.value === true;
  }

  private root(): SessionId {
    return this.rootOf(this.sessionId);
  }

  private ownPath(): string {
    return this.pathOf(this.sessionId);
  }

  private resolve(target: string): SessionId {
    const value = target.trim();
    const tree = [this.root(), ...this.descendants(this.root())];
    const matched = tree.find((id) => id === value);
    if (matched !== undefined) return matched;
    const absolute = value === "/root" || value.startsWith("/root/");
    let current = absolute ? this.root() : this.sessionId;
    const segments = (absolute ? value.slice("/root".length) : value).split("/").filter(Boolean);
    if (!absolute && segments.length === 0) throw new Error(`agent \`${target}\` not found`);
    for (const segment of segments) {
      const next = this.children(current).find((id) => this.agentOf(id)?.name === segment);
      if (next === undefined) throw new Error(`agent \`${target}\` not found`);
      current = next;
    }
    return current;
  }

  private reserveSlot(): void {
    if (
      this.descendants(this.root()).filter((id) => this.isRunning(id)).length >=
      MAX_CONCURRENT_THREADS - 1
    ) {
      throw new Error("agent thread limit reached");
    }
  }

  private mail(
    kind: string,
    recipient: string,
    payload: string,
    options?: { readonly wake?: boolean },
  ): AgentMailMessage {
    return AgentMailMessage.create({
      kind,
      sender: this.ownPath(),
      recipient,
      triggersStep: options?.wake !== false,
      content: [TextBlock.create({ text: payload })],
    });
  }

  private unreadMail(): number {
    const own = this.ownPath();
    return this.context.pending.filter(
      (message) => message instanceof AgentMailMessage && message.recipient === own,
    ).length;
  }

  describeModels(): string {
    return describeModels(this.llm);
  }

  deliverFinalAnswer(payload: string): void {
    const parent = this.subagents.parentId;
    if (parent === undefined) return;
    void this.communication
      .send(parent, [this.mail("FINAL_ANSWER", this.pathOf(parent), payload)])
      .catch(() => {});
  }

  deliverShutdown(): void {
    shutdownAgents.add(this.sessionId);
    this.deliverFinalAnswer("Agent shut down.");
  }

  ensureRoleSeeded(history: readonly Message[]): void {
    const seeded = [...history, ...this.context.pending].some(
      (message) => message.meta.get(RoleField) === this.sessionId,
    );
    if (!seeded) {
      const role = roleMessages(this.sessionId, this.subagents.parentId === undefined);
      if (this.context.length === 0) this.context.pending.unshift(...role);
      else this.context.pending.push(...role);
    }
  }

  markMailSeen(): void {
    this.seenMail = this.unreadMail();
  }

  async spawnAgent(
    args: {
      readonly task_name: string;
      readonly message: string;
      readonly fork_turns?: string;
      readonly fork_context?: boolean;
      readonly agent_type?: string;
      readonly model?: string;
      readonly reasoning_effort?: string;
    },
    callId: ToolCallId,
  ): Promise<{ readonly task_name: string }> {
    const { task_name, message, fork_turns, fork_context, agent_type, model, reasoning_effort } =
      args;
    if (fork_context !== undefined) {
      throw new Error("fork_context is not supported in MultiAgentV2; use fork_turns instead");
    }
    if (message.trim() === "") {
      throw new Error("Empty message can't be sent to an agent");
    }
    const roleName = agent_type?.trim() || "default";
    if (!BUILTIN_ROLES.has(roleName)) {
      throw new Error(`unknown agent_type '${roleName}'`);
    }
    const normalizedForkTurns = fork_turns?.trim().toLowerCase();
    const fork =
      normalizedForkTurns === undefined ||
      normalizedForkTurns === "" ||
      normalizedForkTurns === "all" ||
      /^[1-9]\d*$/.test(normalizedForkTurns);
    if (!fork && normalizedForkTurns !== "none") {
      throw new Error("fork_turns must be `none` or `all`");
    }
    if (!/^[a-z0-9_]+$/.test(task_name) || task_name === "root") {
      throw new Error("task_name must use only lowercase letters, digits, and underscores");
    }
    const path = `${this.ownPath()}/${task_name}`;
    if (this.subagents.get(task_name)) throw new Error(`agent path \`${path}\` already exists`);
    const modelId = model ?? this.digests?.digests.get(this.sessionId)?.get(sessionModelIdField);
    const info = this.llm.models.find(({ id }) => id === modelId);
    if (model !== undefined && info === undefined) {
      throw new Error(
        `Unknown model \`${model}\` for spawn_agent. Available models: ${this.llm.models.map(({ id }) => id).join(", ")}`,
      );
    }
    if (reasoning_effort !== undefined) {
      const supported = info?.get(ReasoningCapabilityField)?.supported;
      const efforts = Array.isArray(supported) ? supported : [];
      if (!efforts.includes(reasoning_effort)) {
        throw new Error(
          `Reasoning effort \`${reasoning_effort}\` is not supported for model \`${modelId}\`. Supported reasoning efforts: ${efforts.join(", ")}`,
        );
      }
    }
    this.reserveSlot();
    const agent = await this.subagents.create({
      name: task_name,
      fork,
      modelId: info?.id,
      reasoning: reasoning_effort,
    });
    const agentId = brand<SessionId>(agent.id);
    const agentContext = this.contextOf(agentId)!;
    if (fork) {
      const pending = agentContext.pending;
      const assistant = agentContext.head instanceof AssistantMessage ? agentContext.head : undefined;
      const call = assistant?.content.find(
        (block): block is ToolCallBlock => block instanceof ToolCallBlock && block.id === callId,
      );
      const answered = pending.some(
        (message) =>
          message instanceof ToolResultMessage &&
          message.toolCallId === callId &&
          message.triggersStep,
      );
      if (call && !answered) {
        pending.push(
          ToolResultMessage.create({
            toolCallId: callId,
            toolName: call.name,
            content: [TextBlock.create({ text: JSON.stringify({ task_name: path }) })],
          }),
        );
      }
      pending.push(
        DeveloperMessage.create({
          content: [TextBlock.create({ text: text.FORKED_CHILD_PREFIX })],
        }),
        ...roleMessages(agentId, false),
      );
    }
    await this.communication.send(agentId, [this.mail("NEW_TASK", path, message)]);
    return { task_name: path };
  }

  async sendMessage(target: string, message: string): Promise<void> {
    if (message.trim() === "") {
      throw new Error("Empty message can't be sent to an agent");
    }
    const id = this.resolve(target);
    await this.communication.send(id, [
      this.mail("MESSAGE", this.pathOf(id), message, { wake: false }),
    ]);
  }

  async followupTask(target: string, message: string): Promise<void> {
    if (message.trim() === "") {
      throw new Error("Empty message can't be sent to an agent");
    }
    const id = this.resolve(target);
    if (id === this.root()) throw new Error("Follow-up tasks can't target the root agent");
    if (!this.isRunning(id)) this.reserveSlot();
    await this.communication.send(id, [this.mail("NEW_TASK", this.pathOf(id), message)]);
  }

  async waitAgent(
    timeoutMs: number | undefined,
    signal: AbortSignal,
    steerSignal: AbortSignal,
  ): Promise<{ readonly message: string; readonly timed_out: boolean }> {
    if (timeoutMs !== undefined && timeoutMs > WAIT_MAX_MS) {
      throw new Error(`timeout_ms must be at most ${WAIT_MAX_MS}`);
    }
    const requested = timeoutMs ?? WAIT_DEFAULT_MS;
    const timeout = Math.max(requested, WAIT_MIN_MS);
    const outcome = await waitFor(
      timeout,
      signal,
      () => {
        if (this.unreadMail() > this.seenMail) return "mail";
        if (
          this.context.pending.some(
            (m) => m instanceof UserMessage && m.triggersStep,
          ) ||
          steerSignal.aborted
        ) {
          return "input";
        }
        return undefined;
      },
      steerSignal,
    );
    const messages = {
      mail: "Wait completed.",
      input: "Wait interrupted by new input.",
      timeout: "Wait timed out.",
    };
    const clamped =
      requested < WAIT_MIN_MS
        ? `\n\nRequested timeout of ${requested}ms was clamped to the minimum of ${WAIT_MIN_MS}ms.`
        : "";
    return { message: messages[outcome] + clamped, timed_out: outcome === "timeout" };
  }

  async interruptAgent(target: string): Promise<{ readonly previous_status: CodexAgentStatus }> {
    const id = this.resolve(target);
    if (id === this.root()) throw new Error("root is not a spawned agent");
    if (id === this.sessionId) {
      throw new Error(
        "an agent cannot interrupt itself; return your result and let the parent interrupt you if needed",
      );
    }
    const previous = await this.statusOf(id);
    this.chatControlOf(id)?.abort();
    return { previous_status: previous };
  }

  async listAgents(pathPrefix?: string): Promise<{
    readonly agents: readonly {
      readonly agent_name: string;
      readonly agent_status: CodexAgentStatus;
    }[];
  }> {
    const trimmed = pathPrefix?.trim();
    const resolvedPrefix =
      trimmed === undefined || trimmed === ""
        ? undefined
        : trimmed === "/root" || trimmed.startsWith("/root/")
          ? trimmed.replace(/\/+$/, "")
          : `${this.ownPath()}/${trimmed.replace(/^\/+|\/+$/g, "")}`;
    const agents = [];
    for (const id of [this.root(), ...this.descendants(this.root())]) {
      const path = this.pathOf(id);
      if (
        resolvedPrefix !== undefined &&
        path !== resolvedPrefix &&
        !path.startsWith(`${resolvedPrefix}/`)
      ) {
        continue;
      }
      agents.push({ agent_name: path, agent_status: await this.statusOf(id) });
    }
    agents.sort((a, b) => a.agent_name.localeCompare(b.agent_name));
    return { agents };
  }

  private async statusOf(id: SessionId): Promise<CodexAgentStatus> {
    const targetControl = this.chatControlOf(id);
    if (targetControl === undefined) return shutdownAgents.has(id) ? "shutdown" : "not_found";
    if (targetControl.isRunning.value) return "running";
    if (this.drafts?.isDraft(id)) return "pending_init";
    const targetContext = this.contextOf(id);
    if (!targetContext) return "not_found";
    const stop = targetContext.state.get(StopField);
    if (stop !== undefined) {
      if (stop instanceof AbortedErrorInfo) return "interrupted";
      return { errored: stop.message };
    }
    let hasReply = false;
    for await (const message of backward(targetContext)) {
      if (message instanceof AssistantMessage) {
        const text = extractText(message.content).trim();
        if (text) return { completed: text };
        hasReply = true;
        continue;
      }
      if (message instanceof UserMessage || message instanceof AgentMailMessage) break;
    }
    return hasReply ? { completed: null } : "pending_init";
  }
}

function roleMessages(sessionId: SessionId, root: boolean): DeveloperMessage[] {
  return [text.roleInstructions(root, MAX_CONCURRENT_THREADS), text.modeInstructions()].map(
    (body) =>
      DeveloperMessage.create({
        content: [TextBlock.create({ text: body })],
        meta: new MessageMeta().set(RoleField, sessionId),
      }),
  );
}

function describeModels(llm: ModelProviderManager): string {
  const models = llm.models.slice(0, MAX_MODEL_OVERRIDES);
  if (models.length === 0) return "No picker-visible model overrides are currently loaded.";
  const lines = models.map((model) => {
    const reasoningCap = model.get(ReasoningCapabilityField);
    const efforts = Array.isArray(reasoningCap?.supported)
      ? reasoningCap.supported.map((effort) =>
          effort === reasoningCap.default ? `${effort} (default)` : effort,
        )
      : [];
    return `- \`${model.id}\`: ${model.name}${efforts.length > 0 ? ` Reasoning efforts: ${efforts.join(", ")}.` : ""}`;
  });
  return `Available model overrides (optional; inherited parent model is preferred):\n${lines.join("\n")}`;
}

async function* backward(context: Context): AsyncIterable<Message> {
  for (let index = context.pending.length - 1; index >= 0; index--) {
    yield context.pending[index]!;
  }
  for await (const { message } of context.readBackward()) {
    yield message;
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

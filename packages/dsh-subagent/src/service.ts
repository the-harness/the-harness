import { SupplementaryField } from "@harness/agent-loop";
import { brand } from "@harness/brand";
import { ChatControlService } from "@harness/chat-control";
import { Context } from "@harness/context";
import { inject, optionalInject } from "@harness/di";
import {
  MessageMeta,
  TextBlock,
  ToolResultMessage,
  UserMessage,
} from "@harness/llm";
import type { ModelId } from "@harness/model";
import { ModelProviderManager, TriggerTurnField } from "@harness/model-provider";
import { ReasoningCapabilityField, type ModelOptionValue } from "@harness/model-selection";
import { SessionManager } from "@harness/session-manager";
import type { SessionId } from "@harness/session-manager/types";
import { AgentMailMessage, SubagentService } from "@harness/subagent";
import { effectScope, getCurrentScope, onScopeDispose, watch, watchEffect } from "reactivity";

export const ROOT_AGENT_NAME = "lead";
export const DEFAULT_MAX_ACTIVE_SUBAGENTS = 8;
export const DEFAULT_MAX_DEPTH = 3;
const WAIT_MIN_MS = 10_000;
const WAIT_DEFAULT_MS = 30_000;
const WAIT_MAX_MS = 3_600_000;

export const SUBAGENT_DELEGATION_CONTEXT =
  'You are a delegated subagent: your permission scope was fixed when you were started and cannot be widened from inside this session — operations that require approval are rejected automatically. When the task needs access beyond that scope, do not retry the denied operation; state the limitation in your reply so the delegating agent can handle it. Messages from other agents begin with "Agent <name> sent a message:". Other user messages come from the human user, who reads this conversation directly. You can still message other agents to coordinate, but answer the human user in your reply.';

const RESULT_DELIVERY_GUIDANCE =
  "Your final answer is delivered automatically if your parent is still online. Include the result and relevant evidence in that answer; the parent does not receive your full transcript, tool output, or reasoning. If your last action is a message to your parent, the completion notice omits your final answer; include the result and relevant evidence in that message.";

export function isDshSubagent(): boolean {
  return optionalInject(SubagentService)?.parentId !== undefined;
}

export function withResultDeliveryGuidance(prompt: string): string {
  return `${prompt}\n\n${RESULT_DELIVERY_GUIDANCE}`;
}

export interface DshSubagentOptions {
  readonly maxDepth?: number;
  readonly maxActiveSubagents?: number;
}

export class DshSubagentService {
  private readonly owner = getCurrentScope();
  private readonly context = inject(Context);
  private readonly subagents = inject(SubagentService);
  private readonly sessions = inject(SessionManager);
  private readonly llm = optionalInject(ModelProviderManager);

  readonly maxDepth: number;
  readonly maxActiveSubagents: number;
  private lastCall: { id: string; deliveredToParent: boolean } | undefined;

  constructor(options: DshSubagentOptions = {}) {
    this.maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
    this.maxActiveSubagents = options.maxActiveSubagents ?? DEFAULT_MAX_ACTIVE_SUBAGENTS;
  }

  get isSubagent(): boolean {
    return this.subagents.parentId !== undefined;
  }

  get depth(): number {
    let d = 0;
    let cur =
      this.subagents.parentId !== undefined ? brand<SessionId>(this.subagents.parentId) : undefined;
    while (cur !== undefined) {
      d += 1;
      const parent = this.agentOf(cur)?.parentId;
      cur = parent !== undefined ? brand<SessionId>(parent) : undefined;
    }
    return d;
  }

  private agentOf(id: SessionId) {
    return this.sessions.sessions.get(id)?.scope.getOptional(SubagentService);
  }

  private contextOf(id: SessionId) {
    return this.sessions.sessions.get(id)?.scope.getOptional(Context);
  }

  private chatControlOf(id: SessionId) {
    return this.sessions.sessions.get(id)?.scope.getOptional(ChatControlService);
  }

  private childrenOf(id: SessionId): SessionId[] {
    return [...this.sessions.sessions.values()]
      .filter((session) => session.parentId === id && this.agentOf(session.id)?.parentId === id)
      .map(({ id }) => id);
  }

  private descendantsOf(id: SessionId): SessionId[] {
    return this.childrenOf(id).flatMap((c) => [c, ...this.descendantsOf(c)]);
  }

  rootId(): SessionId {
    let cur = brand<SessionId>(this.context.id);
    while (true) {
      const parent = this.agentOf(cur)?.parentId;
      if (parent === undefined) return cur;
      cur = brand<SessionId>(parent);
    }
  }

  namePathOf(id: SessionId): string {
    const agent = this.agentOf(id);
    if (agent?.parentId === undefined) return ROOT_AGENT_NAME;
    const parentPath = this.namePathOf(brand<SessionId>(agent.parentId));
    const self = agent.name ?? id;
    return parentPath === ROOT_AGENT_NAME ? self : `${parentPath}/${self}`;
  }

  parentName(): string | undefined {
    const parentId = this.subagents.parentId;
    if (parentId === undefined) return undefined;
    return this.namePathOf(brand<SessionId>(parentId));
  }

  selfName(): string {
    return this.isSubagent ? this.namePathOf(brand<SessionId>(this.context.id)) : ROOT_AGENT_NAME;
  }

  resolveAgentId(target: string): SessionId {
    const value = target.trim();
    if (value === ROOT_AGENT_NAME) return this.rootId();
    const tree = [this.rootId(), ...this.descendantsOf(this.rootId())];
    for (const id of tree) {
      if (this.namePathOf(id) === value || id === value) return id;
    }
    for (const childId of this.childrenOf(brand<SessionId>(this.context.id))) {
      if (this.agentOf(childId)?.name === value) return childId;
    }
    throw new Error(`agent "${target}" not found`);
  }

  runningCountInTree(): number {
    return this.descendantsOf(this.rootId()).filter(
      (id) => this.chatControlOf(id)?.isRunning.value === true,
    ).length;
  }

  waitForTreeWork(): Promise<void> {
    if (!this.owner?.active) return Promise.resolve();
    const waiter = this.owner.run(() => effectScope())!;
    return new Promise((resolve) => {
      waiter.run(() => {
        onScopeDispose(resolve);
        watchEffect(() => {
          if (this.runningCountInTree() === 0) waiter.stop();
        });
      });
    });
  }

  identityContext(options: { readonly teamEnabled?: boolean } = {}): string {
    const parent = this.parentName();
    const self = this.selfName();
    const base =
      parent === undefined
        ? `You are the root agent. Your name is ${JSON.stringify(self)}.`
        : [
            `You are a subagent delegated by agent ${JSON.stringify(parent)}.`,
            `Your name is ${JSON.stringify(self)}.`,
            `The root agent of your collaboration tree is ${JSON.stringify(ROOT_AGENT_NAME)}.`,
          ].join("\n");

    const lines: string[] = [
      'To message other agents, use send_message({ agent: "<agent-name>", message: "..." }).',
    ];
    if (parent !== undefined && !options.teamEnabled) {
      lines.push(
        "When you finish, use send_message to send a self-contained result to the agent that delegated you. Message any agent as soon as a finding changes what it should do next; sending a message does not end your turn.",
      );
    }
    lines.push("Use list_agents({}) to find your collaborator agents and their names.");
    return `${base}\n\n${lines.join("\n")}`;
  }

  delegationContext(): string | undefined {
    return this.isSubagent ? SUBAGENT_DELEGATION_CONTEXT : undefined;
  }

  depthContext(toolName: string): string | undefined {
    if (this.depth < this.maxDepth) return undefined;
    return `Delegation depth for \`${toolName}\`: current ${this.depth}, maximum ${this.maxDepth}, remaining levels 0. Do not call \`${toolName}\` at this depth; carry out the work directly.`;
  }

  recordToolCall(callId: string): void {
    this.lastCall = { id: callId, deliveredToParent: false };
  }

  clearLastCall(): void {
    this.lastCall = undefined;
  }

  consumeLastCallDelivered(): boolean {
    const delivered = this.lastCall?.deliveredToParent ?? false;
    this.lastCall = undefined;
    return delivered;
  }

  notifyParent(text: string): void {
    const parentId = this.subagents.parentId;
    if (parentId === undefined) return;
    const parentContext = this.contextOf(parentId);
    if (!parentContext) return;
    parentContext.pending.messages.push(
      UserMessage.create({
        content: [TextBlock.create({ text })],
      }),
    );
  }

  resolveModel(
    provider?: string,
    model?: string,
    reasoningEffort?: string,
  ): { readonly modelId?: ModelId; readonly reasoning?: ModelOptionValue } {
    if (reasoningEffort !== undefined && (!provider || !model)) {
      throw new Error("`reasoning_effort` requires both `provider` and `model`.");
    }
    if (!provider && !model) return {};
    if (!provider || !model) {
      throw new Error("Both `provider` and `model` must be provided together.");
    }
    const found = this.llm?.models.find((m) => m.provider === provider && m.id === model);
    if (!found) {
      throw new Error(`Unknown model "${model}" for provider "${provider}".`);
    }
    if (reasoningEffort !== undefined) {
      const cap = found.get(ReasoningCapabilityField);
      const supported = Array.isArray(cap?.supported) ? cap.supported : [];
      if (!supported.includes(reasoningEffort)) {
        throw new Error(
          `Reasoning effort "${reasoningEffort}" is not supported for "${provider}/${model}".`,
        );
      }
    }
    return {
      modelId: found.id,
      reasoning: reasoningEffort as ModelOptionValue | undefined,
    };
  }

  async launchSubagent(args: {
    readonly description: string;
    readonly name?: string;
    readonly prompt: string;
    readonly fork: boolean;
    readonly callId?: string;
    readonly modelId?: ModelId;
    readonly reasoning?: ModelOptionValue;
  }): Promise<string> {
    if (this.depth >= this.maxDepth) {
      throw new Error(
        `Delegation depth limit (${this.maxDepth}) reached; carry out the work directly.`,
      );
    }
    if (this.runningCountInTree() >= this.maxActiveSubagents) {
      throw new Error(
        `Subagent concurrency limit (${this.maxActiveSubagents}) reached; wait for an existing subagent to finish.`,
      );
    }
    if (args.name === ROOT_AGENT_NAME) {
      throw new Error(`"${ROOT_AGENT_NAME}" is reserved for the root agent.`);
    }

    const agent = await this.subagents.create({
      name: args.name,
      description: args.description,
      fork: args.fork,
      modelId: args.modelId,
      reasoning: args.reasoning,
    });

    if (args.fork && args.callId) {
      this.contextOf(brand<SessionId>(agent.id))?.pending.messages.push(
        ToolResultMessage.create({
          toolCallId: args.callId,
          toolName: "subagent_fork",
          content: [TextBlock.create({ text: "Context forked to subagent." })],
          isError: false,
        }),
      );
    }

    const childPrompt = withResultDeliveryGuidance(args.prompt);
    void this.subagents.send(agent, childPrompt).catch(() => undefined);
    return `started subagent ${agent.name}`;
  }

  sendMessage(targetAgent: string, message: string, callId: string): string {
    const targetId = this.resolveAgentId(targetAgent);
    if (targetId === this.context.id) {
      throw new Error("Cannot send a message to yourself.");
    }
    const targetContext = this.contextOf(targetId);
    if (!targetContext) {
      throw new Error(`agent "${targetAgent}" is unavailable`);
    }

    const mail = AgentMailMessage.create({
      kind: "AGENT_MESSAGE",
      sender: this.selfName(),
      recipient: this.namePathOf(targetId),
      meta: new MessageMeta().set(TriggerTurnField, true),
      content: [TextBlock.create({ text: message })],
    });
    targetContext.pending.messages.push(mail);
    if (targetId === this.subagents.parentId && this.lastCall?.id === callId) {
      this.lastCall.deliveredToParent = true;
    }
    return `message delivered to agent ${targetAgent}`;
  }

  listAgents(): string {
    const root = this.rootId();
    const collectIds = (id: SessionId): SessionId[] => [
      id,
      ...this.childrenOf(id).flatMap(collectIds),
    ];
    const ids = collectIds(root);
    let running = 0;
    const rows = ids.map((id) => {
      const control = this.chatControlOf(id);
      const isRunning = control?.isRunning.value === true;
      if (isRunning && id !== root) running += 1;
      const status = control ? (isRunning ? "running" : "inactive") : "unavailable";
      const desc = this.agentOf(id)?.description;
      const name = this.namePathOf(id);
      return `${name} [${status}]${desc === undefined ? "" : ` — ${desc}`}`;
    });
    return `Subagent capacity: running=${running}, limit=${this.maxActiveSubagents}\n${rows.join("\n")}`;
  }

  async waitForInput(
    requestedTimeoutMs: number | undefined,
    signal: AbortSignal,
    steerSignal: AbortSignal,
  ): Promise<boolean> {
    const baseline = this.context.pending.messages.length;
    if (
      steerSignal.aborted ||
      (baseline > 0 &&
        this.context.pending.messages.some(
          (m) =>
            m instanceof AgentMailMessage ||
            (m instanceof UserMessage && m.meta.get(SupplementaryField) !== true),
        ))
    ) {
      return false;
    }
    const timeoutMs = Math.min(
      WAIT_MAX_MS,
      Math.max(WAIT_MIN_MS, requestedTimeoutMs ?? WAIT_DEFAULT_MS),
    );
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (val: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        stopWatch();
        signal.removeEventListener("abort", onAbort);
        steerSignal.removeEventListener("abort", onSteer);
        resolve(val);
      };
      const timer = setTimeout(() => finish(true), timeoutMs);
      const onAbort = () => finish(true);
      const onSteer = () => finish(false);
      signal.addEventListener("abort", onAbort, { once: true });
      steerSignal.addEventListener("abort", onSteer, { once: true });
      const stopWatch = watch(
        () => this.context.pending.messages.length,
        (len) => {
          if (len > baseline) finish(false);
        },
      );
    });
  }
}

export function buildSubagentToolSection(maxActiveSubagents: number): string {
  return [
    `Start independent delegations with subagent or subagent_fork together in one assistant message and continue useful work while they run. The concurrency limit of all the subagents is ${maxActiveSubagents}. When only waiting for their results remains, end your turn instead of sleeping or polling; the next result starts a new turn. Collect the subagent results required to complete the task before giving the user a final answer.`,
    "",
    "Bash, formatters, code generators, and scripts can overwrite concurrent edits without conflict detection; coordinate their changes explicitly. The agent integrating the work must review the final diff and run relevant tests.",
  ].join("\n");
}

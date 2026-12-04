import { AgentLoop, SupplementaryField } from "@harness/agent-loop";
import { ChatSession } from "@harness/chat-session";
import type { ChatReasoning } from "@harness/chat-session/types";
import { Context } from "@harness/context";
import { createDescriptor, inject, optionalInject, useServices } from "@harness/di";
import { dshTool } from "@harness/dsh-tools";
import {
  AssistantMessage,
  LlmService,
  TextBlock,
  ToolCallBlock,
  ToolResultMessage,
  UserMessage,
  type Message,
} from "@harness/llm";
import { SessionCatalog } from "@harness/session-catalog";
import { SessionManager } from "@harness/session-manager";
import { AgentMailMessage, SubagentService } from "@harness/subagent";
import { ToolCallService } from "@harness/tool-call";
import { effectScope, getCurrentScope, onScopeDispose, watch, watchEffect } from "reactivity";
import { z } from "zod";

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
  private readonly catalog = inject(SessionCatalog);
  private readonly sessions = inject(SessionManager);

  readonly maxDepth: number;
  readonly maxActiveSubagents: number;

  constructor(options: DshSubagentOptions = {}) {
    this.maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
    this.maxActiveSubagents = options.maxActiveSubagents ?? DEFAULT_MAX_ACTIVE_SUBAGENTS;
  }

  get isSubagent(): boolean {
    return this.subagents.parentId !== undefined;
  }

  get depth(): number {
    let d = 0;
    let cur = this.subagents.parentId;
    while (cur !== undefined) {
      d += 1;
      cur = this.agentOf(cur)?.parentId;
    }
    return d;
  }

  private agentOf(id: string) {
    return this.sessions.get(id)?.get(SubagentService);
  }

  private chatOf(id: string) {
    return this.sessions.get(id)?.get(ChatSession);
  }

  private childrenOf(id: string): string[] {
    return this.catalog.items
      .filter((item) => item.parentId === id && this.agentOf(item.id)?.parentId === id)
      .map((item) => item.id);
  }

  private descendantsOf(id: string): string[] {
    return this.childrenOf(id).flatMap((c) => [c, ...this.descendantsOf(c)]);
  }

  rootId(): string {
    let cur = this.context.id;
    while (true) {
      const parent = this.agentOf(cur)?.parentId;
      if (parent === undefined) return cur;
      cur = parent;
    }
  }

  namePathOf(id: string): string {
    const agent = this.agentOf(id);
    if (agent?.parentId === undefined) return ROOT_AGENT_NAME;
    const parentPath = this.namePathOf(agent.parentId);
    const self = agent.name ?? id;
    return parentPath === ROOT_AGENT_NAME ? self : `${parentPath}/${self}`;
  }

  parentName(): string | undefined {
    const parentId = this.subagents.parentId;
    if (parentId === undefined) return undefined;
    return this.namePathOf(parentId);
  }

  selfName(): string {
    return this.isSubagent ? this.namePathOf(this.context.id) : ROOT_AGENT_NAME;
  }

  resolveAgentId(target: string): string {
    const value = target.trim();
    if (value === ROOT_AGENT_NAME) return this.rootId();
    const tree = [this.rootId(), ...this.descendantsOf(this.rootId())];
    for (const id of tree) {
      if (this.namePathOf(id) === value || id === value) return id;
    }
    // Also check direct child by bare name
    for (const childId of this.childrenOf(this.context.id)) {
      if (this.agentOf(childId)?.name === value) return childId;
    }
    throw new Error(`agent "${target}" not found`);
  }

  runningCountInTree(): number {
    return this.descendantsOf(this.rootId()).filter((id) => this.chatOf(id)?.status.value.runId != null).length;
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
}

export function buildSubagentToolSection(maxActiveSubagents: number): string {
  return [
    `Start independent delegations with subagent or subagent_fork together in one assistant message and continue useful work while they run. The concurrency limit of all the subagents is ${maxActiveSubagents}. When only waiting for their results remains, end your turn instead of sleeping or polling; the next result starts a new turn. Collect the subagent results required to complete the task before giving the user a final answer.`,
    "",
    "Bash, formatters, code generators, and scripts can overwrite concurrent edits without conflict detection; coordinate their changes explicitly. The agent integrating the work must review the final diff and run relevant tests.",
  ].join("\n");
}

function subagentDescription(inheritsConversation: boolean): string {
  const base = inheritsConversation
    ? "Delegate a task to a subagent that inherits this conversation: a child agent seeded with all completed turns so far (it does not see the current in-flight turn). Use this when the subtask builds on this conversation's context — a follow-up analysis, a review, a continuation — without consuming this conversation's context for the work itself. You receive its result, not its intermediate steps."
    : "Delegate a self-contained task to a subagent (a separate agent that works in its own context) to offload focused, independent work — research, a scoped implementation, an analysis — so it does not consume this conversation's context. The subagent returns its result, not its intermediate steps.";
  const lifecycle =
    " This tool starts an independently managed subagent and immediately returns its name. If you are still online when it finishes, the runtime automatically delivers its completion notice. The notice includes the final answer unless the child sent you a message just before finishing. Use `send_message` to steer it while running or continue its conversation after it finishes.";
  const cacheNote = inheritsConversation
    ? " Changing the route can prevent provider-side reuse of the inherited conversation prefix."
    : "";
  return `${base}${lifecycle}${cacheNote}`;
}

export function useDshSubagent(options: DshSubagentOptions = {}): void {
  const context = inject(Context);
  const loop = inject(AgentLoop);
  const chat = inject(ChatSession);
  const subagents = inject(SubagentService);
  const catalog = inject(SessionCatalog);
  const sessions = inject(SessionManager);
  const llm = inject(LlmService);
  const toolCall = inject(ToolCallService);
  useServices([createDescriptor(DshSubagentService, options)]);
  const dshSubagent = inject(DshSubagentService);

  const chatOf = (id: string) => sessions.get(id)?.get(ChatSession);
  const agentOf = (id: string) => sessions.get(id)?.get(SubagentService);
  const selfName = () => dshSubagent.selfName();

  let lastCall: { id: string; deliveredToParent: boolean } | undefined;
  if (dshSubagent.isSubagent) {
    toolCall.hooks.execute.use(({ call }, next) => {
      lastCall = { id: call.id, deliveredToParent: false };
      return next();
    });
    context.hooks.batch.use((messages, next) => {
      const batch = next(messages);
      const claimedInput = batch.messages.some((message) =>
        (message instanceof UserMessage || message instanceof AgentMailMessage) &&
        !message.meta.get(SupplementaryField),
      );
      if (claimedInput) lastCall = undefined;
      return batch;
    });
  }

  // Settlement notice delivered to parent when a child run ends
  chat.hooks.runEnd.use((end, next) => {
    next();
    const sentToParent = lastCall?.deliveredToParent;
    lastCall = undefined;
    const parentId = subagents.parentId;
    if (parentId === undefined) return;
    const parentChat = chatOf(parentId);
    if (!parentChat) return;

    const childName = selfName();
    const subject = `Background subagent ${childName}`;
    let summary: string;
    if (end.stopReason === "aborted") {
      summary = `${subject} was stopped before it finished.`;
    } else if (end.stopReason === "error") {
      summary = `${subject} failed before it finished.`;
    } else {
      summary = `${subject} finished and will do no further work unless you send it more.`;
    }

    const closing = sentToParent
      ? "It sent you a message just before finishing, so its closing message is omitted."
      : end.reply && end.reply.trim().length > 0
        ? `Its closing message:\n\n${end.reply}`
        : "It left no closing message.";

    const diagnostic =
      end.stopReason === "error" && end.error ? `\n\nError: ${end.error}` : "";

    parentChat.append(
      UserMessage.create({
        content: [TextBlock.create({ text: `${summary}\n\n${closing}${diagnostic}` })],
      }),
      { trigger: true },
    );
  });

  // Wake up idle session when AgentMailMessage arrives
  loop.hooks.shouldSend.use((input, next) => {
    if (next(input)) return true;
    const unresolved = new Set<string>();
    let hasMail = false;
    for (const message of context.pending) {
      if (message instanceof AssistantMessage) {
        hasMail = false;
        for (const block of message.content) {
          if (block instanceof ToolCallBlock) unresolved.add(block.id);
        }
      } else if (message instanceof ToolResultMessage) {
        unresolved.delete(message.toolCallId);
      } else if (message instanceof AgentMailMessage) {
        hasMail = true;
      }
    }
    return hasMail && unresolved.size === 0;
  });

  // Format AgentMailMessage for the model as "Agent <sender> sent a message: <content>"
  loop.hooks.transformContext.use(async (input, next) => {
    const payload = await next(input);
    const messages: Message[] = payload.messages.map((msg) => {
      if (!(msg instanceof AgentMailMessage)) return msg;
      const body = msg.content
        .filter((b): b is TextBlock => b instanceof TextBlock)
        .map((b) => b.text)
        .join("\n");
      return UserMessage.create({
        id: msg.id,
        content: [TextBlock.create({ text: `Agent ${msg.sender} sent a message: ${body}` })],
      });
    });
    return { ...payload, messages };
  });

  const spawnParams = z.object({
    description: z
      .string()
      .describe(
        "A short (3-5 word) description of the delegated task, for display. Use the language of the user's current request.",
      ),
    name: z
      .string()
      .optional()
      .describe(
        "Optional short name for the subagent, unique among the subagents you create: lower-case letters, digits, and hyphens, starting with a letter, at most 32 characters; lead is reserved for the root agent. Omitted names default to agent-1, agent-2, and so on.",
      ),
    prompt: z
      .string()
      .describe(
        "The complete, self-contained task for the subagent. It does not share this conversation's context, so include everything it needs.",
      ),
    provider: z
      .string()
      .optional()
      .describe(
        "LLM provider id for the subagent; requires `model`. Set only when the task needs a different model; omit `provider`, `model`, and `reasoning_effort` to run the subagent on your current model and reasoning effort. Use a provider id listed by `list_subagent_models`.",
      ),
    model: z.string().optional().describe("Model id within that provider; requires `provider`."),
    reasoning_effort: z
      .string()
      .optional()
      .describe(
        "Reasoning effort id; requires `provider` and `model`. Omit to use that model's default effort.",
      ),
  });

  const forkParams = z.object({
    description: z
      .string()
      .describe(
        "A short (3-5 word) description of the delegated task, for display. Use the language of the user's current request.",
      ),
    name: z
      .string()
      .optional()
      .describe(
        "Optional short name for the subagent, unique among the subagents you create: lower-case letters, digits, and hyphens, starting with a letter, at most 32 characters; lead is reserved for the root agent. Omitted names default to agent-1, agent-2, and so on.",
      ),
    prompt: z
      .string()
      .describe(
        "The task for the subagent. It already sees this conversation's completed turns, so build on them freely and state only what is new.",
      ),
  });

  async function launchSubagent(args: {
    readonly description: string;
    readonly name?: string;
    readonly prompt: string;
    readonly fork: boolean;
    readonly modelId?: string;
    readonly reasoning?: ChatReasoning;
  }): Promise<string> {
    if (dshSubagent.depth >= dshSubagent.maxDepth) {
      throw new Error(
        `Delegation depth limit (${dshSubagent.maxDepth}) reached; carry out the work directly.`,
      );
    }
    if (dshSubagent.runningCountInTree() >= dshSubagent.maxActiveSubagents) {
      throw new Error(
        `Subagent concurrency limit (${dshSubagent.maxActiveSubagents}) reached; wait for an existing subagent to finish.`,
      );
    }
    if (args.name === ROOT_AGENT_NAME) {
      throw new Error(`"${ROOT_AGENT_NAME}" is reserved for the root agent.`);
    }

    const agent = await subagents.create({
      name: args.name,
      description: args.description,
      fork: args.fork,
      modelId: args.modelId,
      reasoning: args.reasoning,
    });

    const childPrompt = withResultDeliveryGuidance(args.prompt);
    void subagents.send(agent, childPrompt).catch(() => undefined);
    return `started subagent ${agent.name}`;
  }

  toolCall.useTool(
    dshTool({
      name: "subagent",
      description: subagentDescription(false),
      parameters: spawnParams,
      async execute(args) {
        let modelId: string | undefined;
        if (args.provider && args.model) {
          modelId = `${args.provider}:${args.model}`;
        } else if (args.provider || args.model) {
          throw new Error("Both `provider` and `model` must be provided together.");
        }
        const text = await launchSubagent({
          description: args.description,
          name: args.name,
          prompt: args.prompt,
          fork: false,
          modelId,
          reasoning: args.reasoning_effort as ChatReasoning | undefined,
        });
        return [TextBlock.create({ text })];
      },
    }),
  );

  toolCall.useTool(
    dshTool({
      name: "subagent_fork",
      description: subagentDescription(true),
      parameters: forkParams,
      async execute(args) {
        const text = await launchSubagent({
          description: args.description,
          name: args.name,
          prompt: args.prompt,
          fork: true,
        });
        return [TextBlock.create({ text })];
      },
    }),
  );

  toolCall.useTool(
    dshTool({
      name: "send_message",
      description:
        "Send a message to an agent. A working agent receives it at its next step; an idle agent starts a new turn with it. Returns delivery confirmation.",
      parameters: z.object({
        agent: z
          .string()
          .describe("The name of another agent in your subagent tree, as shown by list_agents."),
        message: z.string().describe("The message to deliver to the agent."),
      }),
      execute(args, { callId }) {
        const targetId = dshSubagent.resolveAgentId(args.agent);
        if (targetId === context.id) {
          throw new Error("Cannot send a message to yourself.");
        }
        const targetChat = chatOf(targetId);
        if (!targetChat) {
          throw new Error(`agent "${args.agent}" is unavailable`);
        }

        const mail = AgentMailMessage.create({
          kind: "AGENT_MESSAGE",
          sender: selfName(),
          recipient: dshSubagent.namePathOf(targetId),
          content: [TextBlock.create({ text: args.message })],
        });
        targetChat.append(mail, { trigger: true });
        if (targetId === subagents.parentId && lastCall?.id === callId) {
          lastCall.deliveredToParent = true;
        }
        return [TextBlock.create({ text: `message delivered to agent ${args.agent}` })];
      },
    }),
  );

  toolCall.useTool(
    dshTool({
      name: "list_agents",
      description:
        "List your entire subagent tree: the root agent and all reachable continuable descendants, including yourself. Shared capacity reports running/limit; do not spawn more agents when capacity is limited. Rows carry names, descriptions, and status. A descendant's name is its path from the root, such as reviewer/checker. You can message any other agent in the subagent tree. running means it is working; inactive means no turn is executing; it does not indicate task completion, success, or failure. corrupt, unsupported, or unavailable means this row's own descendants could not be read; the row itself is still a member you can message. While you remain active, you will be notified when a direct child finishes; there is no need to keep checking its status. Use send_message to continue the conversation.",
      parameters: z.object({}),
      execute() {
        const root = dshSubagent.rootId();
        const collectIds = (id: string): string[] => {
          const children = catalog.items
            .filter((item) => item.parentId === id && agentOf(item.id)?.parentId === id)
            .map((item) => item.id);
          return [id, ...children.flatMap(collectIds)];
        };
        const ids = collectIds(root);
        let running = 0;
        const rows = ids.map((id) => {
          const c = chatOf(id);
          const isRunning = c?.status.value.runId != null;
          if (isRunning && id !== root) running += 1;
          const status = c ? (isRunning ? "running" : "inactive") : "unavailable";
          const desc = agentOf(id)?.description;
          const name = dshSubagent.namePathOf(id);
          return `${name} [${status}]${desc === undefined ? "" : ` — ${desc}`}`;
        });
        const text = `Subagent capacity: running=${running}, limit=${dshSubagent.maxActiveSubagents}\n${rows.join("\n")}`;
        return [TextBlock.create({ text })];
      },
    }),
  );

  toolCall.useTool(
    dshTool({
      name: "wait_agent",
      description:
        "Wait for input at your next step, including agent messages, completion notifications, and user steering. Returns immediately if new input is pending. `timedOut: false` means new input is pending. Pending input is delivered to the model after code execution finishes.",
      parameters: z.object({
        timeout_ms: z
          .number()
          .int()
          .optional()
          .describe("Wait duration in milliseconds, from 10000 through 3600000. Defaults to 30000."),
      }),
      async execute(args, { abortSignal: signal, acceptRelease }) {
        const steerSignal = acceptRelease();
        const baseline = context.pending.length;
        if (
          steerSignal.aborted ||
          (baseline > 0 && context.pending.some((m) => m instanceof AgentMailMessage || m instanceof UserMessage))
        ) {
          return [TextBlock.create({ text: JSON.stringify({ timedOut: false }) })];
        }
        const timeoutMs = Math.min(
          WAIT_MAX_MS,
          Math.max(WAIT_MIN_MS, args.timeout_ms ?? WAIT_DEFAULT_MS),
        );
        const timedOut = await new Promise<boolean>((resolve) => {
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
            () => context.pending.length,
            (len) => {
              if (len > baseline) finish(false);
            },
          );
        });
        return [TextBlock.create({ text: JSON.stringify({ timedOut }) })];
      },
    }),
  );

  toolCall.useTool(
    dshTool({
      name: "list_subagent_models",
      description:
        "Inspect the routes available for explicit subagent model selection. No arguments: authorized providers. `provider`: that provider's authorized models. `provider` + `model`: that model and its reasoning efforts.",
      parameters: z.object({
        provider: z.string().optional().describe("Provider id from the no-argument listing."),
        model: z.string().optional().describe("Exact model id; requires provider."),
      }),
      execute(args) {
        const models = llm.models;
        if (!args.provider) {
          const providers = new Set(models.map((m) => m.provider));
          const text =
            providers.size === 0
              ? "(no LLM providers)"
              : [...providers].map((p) => `${p} — ${p}`).join("\n");
          return [TextBlock.create({ text })];
        }
        const providerModels = models.filter((m) => m.provider === args.provider);
        if (!args.model) {
          const text =
            providerModels.length === 0
              ? `(no advertised models for ${args.provider})`
              : providerModels.map((m) => `${args.provider}/${m.id} — ${m.name}`).join("\n");
          return [TextBlock.create({ text })];
        }
        const found = providerModels.find((m) => m.id === args.model);
        if (!found) {
          throw new Error(`Unknown model "${args.model}" for provider "${args.provider}".`);
        }
        return [
          TextBlock.create({
            text: `${found.provider}/${found.id} — ${found.name}\nReasoning efforts:\n(no advertised reasoning efforts)`,
          }),
        ];
      },
    }),
  );
}

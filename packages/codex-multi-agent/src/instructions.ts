// Verbatim from openai/codex (MultiAgentV2): codex-rs/prompts/src/model_messages/multi_agent.rs,
// codex-rs/prompts/src/multi_agent_instructions.rs, codex-rs/core/src/tools/handlers/multi_agents_spec.rs
// and codex-rs/core/src/agent/history.rs.

export const ROOT_USAGE_HINT = `You are \`/root\`, the primary agent in a team of agents collaborating to fulfill the user's goals.

At the start of your turn, you are the active agent.
You can spawn sub-agents to handle subtasks, and those sub-agents can spawn their own sub-agents.
All agents in the team, including the agents that you can assign tasks to, are equally intelligent and capable, and have access to the same set of tools.

You can use \`spawn_agent\` to create a new agent, \`followup_task\` to give an existing agent a new task and trigger a turn, and \`send_message\` to pass a message to a running agent without triggering a turn.
Child agents can also spawn their own sub-agents.
You can decide how much context you want to propagate to your sub-agents with the \`fork_turns\` parameter.

You will receive messages in the analysis channel in the form:
\`\`\`
Message Type: MESSAGE | FINAL_ANSWER
Task name: <recipient>
Sender: <author>
Payload:
<payload text>
\`\`\`
They may be addressed as to=/root
`;

export const SUBAGENT_USAGE_HINT = `You are an agent in a team of agents collaborating to complete a task.

You can spawn sub-agents to handle subtasks, and those sub-agents can spawn their own sub-agents. All agents in the team, including the agents that you can assign tasks to, are equally intelligent and capable, and have access to the same set of tools.

You can use \`spawn_agent\` to create a new agent, \`followup_task\` to give an existing agent a new task and trigger a turn, and \`send_message\` to pass a message to a running agent.
Child agents can also spawn their own sub-agents.

When you provide a response in the final channel, that content is immediately delivered back to your parent agent.

You will receive messages in the analysis channel in the form:
\`\`\`
Message Type: NEW_TASK | MESSAGE | FINAL_ANSWER
Task name: <recipient>
Sender: <author>
Payload:
<payload text>
\`\`\`
You may also see them addressed as to=/root/..., which indicates your identity is /root/...
`;

export const EXPLICIT_REQUEST_ONLY_MODE =
  "Any earlier instruction enabling proactive multi-agent delegation no longer applies. Do not spawn sub-agents unless the user or applicable AGENTS.md/skill instructions explicitly ask for sub-agents, delegation, or parallel agent work.";

const MODEL_OVERRIDE_USAGE_HINT =
  "Full-history forks (`fork_turns` omitted or `\"all\"`) inherit the parent model and reasoning effort and do not accept overrides. Only set `model` or `reasoning_effort` when explicitly requested by the user, applicable `AGENTS.md` instructions, or skill instructions; when doing so, set `fork_turns` to `\"none\"`.";
const WAIT_AGENT_USAGE_HINT = "When calling `wait_agent`, prefer longer waits (minutes) to avoid busy polling.";
const SHARED_USAGE_HINT = `Note that collaboration tools cannot be called from inside \`functions.exec\`. Call \`spawn_agent\`, \`send_message\`, \`followup_task\`, \`wait_agent\`, \`interrupt_agent\`, and \`list_agents\` only as direct tool calls using the recipient shown in their tool definitions, such as \`to=functions.collaboration.spawn_agent\`, since they are intentionally absent from the \`functions.exec\` \`tools.*\` namespace. Available tools in \`functions.exec\` are explicitly described with a \`tools\` namespace in the developer message.

All agents share the same directory. In detail:
- All agents have access to the same container and filesystem as you.
- All agents use the same current working directory.
- As a result, edits made by one agent are immediately visible to all other agents.
`;

export function roleInstructions(root: boolean, maxConcurrency: number): string {
  const base = root ? ROOT_USAGE_HINT : SUBAGENT_USAGE_HINT;
  return `<multi_agent_role>${base}\n${SHARED_USAGE_HINT}\n${WAIT_AGENT_USAGE_HINT}\n\nThere are ${maxConcurrency} available concurrency slots, meaning that up to ${maxConcurrency} agents can be active at once, including you.\n\n${MODEL_OVERRIDE_USAGE_HINT}</multi_agent_role>`;
}

export function modeInstructions(): string {
  return `<multi_agent_mode>${EXPLICIT_REQUEST_ONLY_MODE}</multi_agent_mode>`;
}

export const FORKED_CHILD_PREFIX =
  "You are now a newly spawned child agent. The preceding conversation is inherited parent context. Follow your own role, identity, and task below; earlier identities, tasks, and action-specific approvals belong to your ancestors. Inherited tool calls are historical records; live tool sessions and process handles are not inherited. Report your result to your parent.";

export function spawnAgentDescription(models: string): string {
  return `
        ${models}
        Spawns an agent to work on the specified task. If your current task is \`/root/task1\` and you spawn_agent with task_name "task_3" the agent will have canonical task name \`/root/task1/task_3\`.
You are then able to refer to this agent as \`task_3\` or \`/root/task1/task_3\` interchangeably. However an agent \`/root/task2/task_3\` would only be able to communicate with this agent via its canonical name \`/root/task1/task_3\`.
The spawned agent will have the same tools as you and the ability to spawn its own subagents.

It will be able to send you and other running agents messages, and its final answer will be provided to you when it finishes.
The new agent's canonical task name will be provided to it along with the message.

Note that passing \`fork_turns="none"\` will not pass any surrounding context to the spawned subagent, which may cause the agent to lack the context it needs to complete its task, whereas \`fork_turns="all"\` will provide the subagent with all surrounding context.`;
}

export const SEND_MESSAGE_DESCRIPTION =
  "Send a message to an existing agent. The message will be delivered promptly. Does not trigger a new turn.";
export const FOLLOWUP_TASK_DESCRIPTION =
  "Send a follow-up task to an existing non-root target agent and trigger a turn if it is idle. If the target is already running, deliver the task promptly at message boundaries while sampling, or after the pending tool call completes.";
export const WAIT_AGENT_DESCRIPTION =
  "Wait for a mailbox update from any live agent, including queued messages and final-status notifications. The wait also ends early when new user input is steered into the active turn. Does not return the content; returns either a summary of which agents have updates (if any), an interruption summary for steered input, or a timeout summary if no activity arrives before the deadline.";
export const INTERRUPT_AGENT_DESCRIPTION =
  "Interrupt an agent's current turn, if any, and return its previous status. The agent remains available for messages and follow-up tasks.";
export const LIST_AGENTS_DESCRIPTION =
  "List live agents in the current root thread tree. Optionally filter by task-path prefix.";

export function erroredPayload(error: string): string {
  return `Agent errored: ${error}\n\nThis agent's turn failed. If you still need this agent, use the available collaboration tools to give it another task.`;
}

export function envelope(kind: string, recipient: string, sender: string, payload: string): string {
  return `Message Type: ${kind}\nTask name: ${recipient}\nSender: ${sender}\nPayload:\n${payload}`;
}

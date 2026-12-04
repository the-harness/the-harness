import { createDescriptor, inject, useServices } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionManager } from "@harness/session-manager";
import { StateSyncServerService } from "@harness/state-sync";
import { KimiSwarmRpcContract, KimiSwarmStateSyncContract } from "./contract.ts";
import { KimiSwarmService } from "./service.ts";

export * from "./types.ts";
export { KimiSwarmRpcContract, KimiSwarmStateSyncContract } from "./contract.ts";
export {
  AGENT_SWARM_MAX_CONCURRENCY_ENV,
  AgentRunBatch,
  INITIAL_LAUNCH_INTERVAL_MS,
  INITIAL_LAUNCH_LIMIT,
  resolveSwarmMaxConcurrency,
  type AgentRunBatchOptions,
  type QueuedSwarmTask,
  type SwarmBatchAttemptHandle,
  type SwarmBatchLauncher,
  type SwarmBatchRunResult,
} from "./agentRunBatch.ts";
export {
  AGENT_SWARM_DESCRIPTION,
  AGENT_SWARM_FORK_DESCRIPTION,
  SWARM_ENTER_REMINDER,
  SWARM_EXIT_REMINDER,
  SWARM_MODE_OFF_MESSAGE,
  mixedAgentSwarmDeniedMessage,
  multipleAgentSwarmDeniedMessage,
} from "./prompts.ts";
export {
  AgentSwarmToolInputSchema,
  MAX_AGENT_SWARM_SUBAGENTS,
  PROMPT_TEMPLATE_PLACEHOLDER,
  useAgentSwarmTool,
  type AgentSwarmToolInput,
} from "./agentSwarmTool.ts";
export { KimiSwarmService, SwarmSlashCommand, resolveSwarmTimeoutMs } from "./service.ts";

/** 在会话作用域注册 KimiSwarmService 与同步契约。 */
export function useKimiSwarmHandlers(): void {
  inject(SessionManager).useSessionSetup(({ id }) => {
    useServices([createDescriptor(KimiSwarmService, id)]);
    const swarm = inject(KimiSwarmService);
    inject(StateSyncServerService).useHandlers(KimiSwarmStateSyncContract, {
      mode: () => swarm.modeHost,
      runs: () => swarm.runsHost,
    });
    inject(RpcServerService).useHandlers(KimiSwarmRpcContract, {
      setMode: (input) => (input.active ? swarm.enter(input.trigger ?? "command") : swarm.exit()),
      abortSwarm: (input) => swarm.abortSwarm(input.toolCallId),
    });
  });
}

/** 在当前 agent 作用域挂载 AgentSwarm 工具与轮次钩子。 */
export function useKimiSwarm(): KimiSwarmService {
  const swarm = inject(KimiSwarmService);
  swarm.mountAgentHooks();
  return swarm;
}

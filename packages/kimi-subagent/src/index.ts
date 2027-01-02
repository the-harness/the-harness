export * from "./types.ts";
export { KimiSubagentRpcContract, KimiSubagentStateSyncContract } from "./contract.ts";
export {
  AGENT_TOOLS,
  CODER_TOOLS,
  DEFAULT_PROFILE_NAME,
  EXPLORE_TOOLS,
  KimiAgentProfileRegistry,
  PLAN_TOOLS,
  buildProfileDescriptions,
  isToolAllowedForProfile,
  matchesProfileTool,
} from "./profiles.ts";
export {
  AGENT_BACKGROUND_DESCRIPTION,
  AGENT_BACKGROUND_DISABLED_DESCRIPTION,
  AGENT_DESCRIPTION_BASE,
  CODER_ROLE_OVERLAY,
  EXPLORE_ROLE_OVERLAY,
  PLAN_ROLE_OVERLAY,
  SUBAGENT_BACKGROUND_TASK_NOTICE,
  TASK_AGENT_ROLE_PREFIX,
  buildSubagentModelsReminder,
  stripParameterProperty,
} from "./prompts.ts";
export { collectGitContext } from "./gitContext.ts";
export {
  generateSubagentId,
  isRateLimitError,
  KimiSubagentService,
  resolveSubagentTimeoutMs,
  type KimiSubagentHooks,
  type KimiSubagentRunGuardInput,
  type KimiSubagentSetupContext,
  type KimiSubagentStartContext,
} from "./service.ts";
export {
  BACKGROUND_AGENT_UNAVAILABLE,
  KimiAgentToolDefinition,
  NO_PARTIAL_OUTPUT,
  PARTIAL_OUTPUT_NOTICE,
  RESUME_WITH_TYPE_UNAVAILABLE,
  SUBAGENT_STOPPED_MESSAGE,
  SubagentToolInputSchema,
  USER_INTERRUPTED_SUBAGENT_MESSAGE,
  type SubagentToolInput,
} from "./agentTool.ts";

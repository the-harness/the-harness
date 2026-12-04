import { collectGitContext } from "./gitContext.ts";
import {
  CODER_ROLE_OVERLAY,
  EXPLORE_ROLE_OVERLAY,
  PLAN_ROLE_OVERLAY,
  TASK_AGENT_ROLE_PREFIX,
} from "./prompts.ts";
import type { KimiAgentProfile } from "./types.ts";

export const DEFAULT_PROFILE_NAME = "coder";

export const AGENT_TOOLS = [
  "Read",
  "Write",
  "Edit",
  "Grep",
  "Glob",
  "Bash",
  "TaskList",
  "TaskOutput",
  "TaskStop",
  "WaitFor",
  "ReadMediaFile",
  "TodoList",
  "Skill",
  "WebSearch",
  "Agent",
  "AgentSwarm",
  "FetchURL",
  "AskUserQuestion",
  "mcp__*",
] as const;

export const CODER_TOOLS = [
  "Bash",
  "Edit",
  "Glob",
  "Grep",
  "Read",
  "ReadMediaFile",
  "Skill",
  "TaskList",
  "TaskOutput",
  "TaskStop",
  "TodoList",
  "WaitFor",
  "WebSearch",
  "FetchURL",
  "Write",
  "mcp__*",
] as const;

export const EXPLORE_TOOLS = [
  "Bash",
  "Read",
  "ReadMediaFile",
  "Glob",
  "Grep",
  "WebSearch",
  "FetchURL",
] as const;

export const PLAN_TOOLS = [
  "Read",
  "ReadMediaFile",
  "Glob",
  "Grep",
  "WebSearch",
  "FetchURL",
] as const;

const BUILTIN_PROFILES: readonly KimiAgentProfile[] = [
  {
    name: "agent",
    description: "Default agent",
    tools: AGENT_TOOLS,
    subagents: ["coder", "explore", "plan"],
  },
  {
    name: "coder",
    description:
      "General software engineering agent — the only subagent type with file-editing tools; use it for any delegated task that must modify code.",
    whenToUse:
      "Use this agent for non-trivial software engineering work that may require reading files, editing code, running commands, and returning a compact but technically complete summary to the parent agent.",
    tools: CODER_TOOLS,
    roleInstructions: CODER_ROLE_OVERLAY,
  },
  {
    name: "explore",
    description: "Fast codebase exploration with prompt-enforced read-only behavior.",
    whenToUse:
      'Fast agent specialized for exploring codebases: it finds files by patterns (e.g. "src/**/*.yaml"), searches code for keywords (e.g. "database connection"), and answers questions about the codebase (e.g. "how does the auth module work?"). When calling this agent, specify the desired thoroughness level: "quick" for basic searches, "medium" for moderate exploration, or "thorough" for comprehensive analysis across multiple locations and naming conventions.',
    tools: EXPLORE_TOOLS,
    readOnly: true,
    roleInstructions: `${TASK_AGENT_ROLE_PREFIX}\n\n${EXPLORE_ROLE_OVERLAY}`,
    promptPrefix: collectGitContext,
  },
  {
    name: "plan",
    description: "Read-only implementation planning and architecture design.",
    whenToUse:
      "Use this agent when the parent agent needs a step-by-step implementation plan, key file identification, and architectural trade-off analysis before code changes are made.",
    tools: PLAN_TOOLS,
    readOnly: true,
    roleInstructions: PLAN_ROLE_OVERLAY,
  },
];

export function matchesProfileTool(pattern: string, toolName: string): boolean {
  if (pattern === toolName) return true;
  if (pattern === "mcp__*") return toolName.startsWith("mcp__");
  if (pattern.endsWith("*")) return toolName.startsWith(pattern.slice(0, -1));
  return false;
}

export function isToolAllowedForProfile(
  profile: Pick<KimiAgentProfile, "tools" | "disallowedTools">,
  toolName: string,
): boolean {
  if (profile.disallowedTools?.some((pattern) => matchesProfileTool(pattern, toolName))) {
    return false;
  }
  if (profile.tools === undefined) return true;
  return profile.tools.some((pattern) => matchesProfileTool(pattern, toolName));
}

function canDelegateTools(profile: KimiAgentProfile): boolean {
  return isToolAllowedForProfile(profile, "Agent") || isToolAllowedForProfile(profile, "AgentSwarm");
}

export class KimiAgentProfileRegistry {
  private readonly profiles = new Map<string, KimiAgentProfile>();

  constructor() {
    for (const profile of BUILTIN_PROFILES) {
      this.profiles.set(profile.name, profile);
    }
  }

  register(profile: KimiAgentProfile): void {
    this.profiles.set(profile.name, profile);
  }

  get(name: string): KimiAgentProfile | undefined {
    return this.profiles.get(name);
  }

  list(): readonly KimiAgentProfile[] {
    return [...this.profiles.values()];
  }

  /** 按 Kimi Code 规则列出可选子代理，并默认屏蔽可继续嵌套委派的 profile。 */
  allowedTargets(callerProfileName: string): readonly KimiAgentProfile[] {
    const caller = this.profiles.get(callerProfileName);
    const explicit = caller?.subagents;
    if (explicit !== undefined) {
      return explicit
        .map((name) => this.profiles.get(name))
        .filter((profile): profile is KimiAgentProfile => profile !== undefined);
    }
    return this.list().filter((profile) => profile.name !== "agent" && !canDelegateTools(profile));
  }
}

export function buildProfileDescriptions(
  profiles: readonly KimiAgentProfile[],
  availableToolNames: readonly string[],
): string {
  return profiles
    .map((profile) => {
      const details = [profile.description, profile.whenToUse].filter(
        (part): part is string => part !== undefined && part.length > 0,
      );
      const header =
        details.length === 0 ? `- ${profile.name}` : `- ${profile.name}: ${details.join(" ")}`;
      const effectiveTools = availableToolNames.filter((name) =>
        isToolAllowedForProfile(profile, name),
      );
      return effectiveTools.length === 0
        ? `${header}\n  Tools: none`
        : `${header}\n  Tools: ${effectiveTools.join(", ")}`;
    })
    .join("\n");
}

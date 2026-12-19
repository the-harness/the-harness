import type { AgentPresetId } from "@harness/agent-preset/types";
import { brand } from "@harness/brand";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";
import type { AcpCatalogEntry, AcpPermissionMode } from "./contract.ts";
import { getAcpCatalogIcon } from "./icons.ts";

export interface AcpCatalogTemplate {
  readonly id: AgentPresetId;
  readonly name: string;
  readonly description: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly permissionMode?: AcpPermissionMode;
  readonly installUrl: string;
}

export const ACP_AGENT_CATALOG: readonly AcpCatalogTemplate[] = (
  [
    {
      id: "antigravity",
    name: "Antigravity",
    description: "Google Antigravity CLI coding agent via ACP",
    command: "agy",
    args: ["acp"],
    installUrl: "https://antigravity.google/docs/cli/acp",
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    description: "Google Gemini CLI coding agent",
    command: "gemini",
    args: ["--experimental-acp"],
    installUrl: "https://github.com/google-gemini/gemini-cli",
  },
  {
    id: "cursor",
    name: "Cursor",
    description: "Cursor's coding agent",
    command: "cursor-agent",
    args: ["acp"],
    installUrl: "https://docs.cursor.com/en/cli/overview",
  },
  {
    id: "kimi",
    name: "Kimi Code",
    description: "Moonshot AI Kimi Code CLI via ACP",
    command: "kimi",
    args: ["acp"],
    installUrl: "https://www.kimi.com/coding",
  },
  {
    id: "cline",
    name: "Cline",
    description: "Autonomous coding agent CLI",
    command: "npx",
    args: ["-y", "cline", "--acp"],
    installUrl: "https://cline.bot/cli",
  },
  {
    id: "qwen-code",
    name: "Qwen Code",
    description: "Alibaba's open-source AI coding agent",
    command: "qwen",
    args: ["--acp"],
    installUrl: "https://github.com/QwenLM/qwen-code",
  },
  {
    id: "kiro",
    name: "Kiro",
    description: "AWS Kiro CLI coding agent",
    command: "kiro-cli",
    args: ["acp"],
    installUrl: "https://kiro.dev/cli/",
  },
  {
    id: "goose",
    name: "Goose",
    description: "Block's extensible open-source AI coding agent",
    command: "goose",
    args: ["acp"],
    installUrl: "https://block.github.io/goose/",
  },
  {
    id: "hermes",
    name: "Hermes Agent",
    description: "Nous Research's self-improving AI agent",
    command: "hermes",
    args: ["acp"],
    installUrl: "https://hermes-agent.nousresearch.com/",
  },
  {
    id: "auggie",
    name: "Auggie CLI",
    description: "Augment Code's software agent",
    command: "npx",
    args: ["-y", "@augmentcode/auggie", "--acp"],
    env: { AUGMENT_DISABLE_AUTO_UPDATE: "1" },
    installUrl: "https://www.augmentcode.com/",
  },
  {
    id: "devin",
    name: "Devin CLI",
    description: "Cognition's Devin for Terminal via ACP",
    command: "devin",
    args: ["acp"],
    installUrl: "https://cli.devin.ai/docs",
  },
  {
    id: "amp-acp",
    name: "Amp",
    description: "ACP wrapper for Amp coding agent",
    command: "amp-acp",
    args: [],
    installUrl: "https://github.com/tao12345666333/amp-acp",
  },
  {
    id: "codebuddy-code",
    name: "Codebuddy Code",
    description: "Tencent Cloud's intelligent coding tool",
    command: "codebuddy",
    args: ["--acp"],
    installUrl: "https://www.codebuddy.cn/cli/",
  },
  {
    id: "cortex-code",
    name: "Cortex Code",
    description: "Snowflake's Cortex Code coding agent",
    command: "cortex",
    args: ["acp", "serve"],
    installUrl: "https://docs.snowflake.com/en/user-guide/cortex-code/cortex-code-cli",
  },
  {
    id: "deepagents",
    name: "DeepAgents",
    description: "AI coding agent powered by LangChain",
    command: "npx",
    args: ["-y", "deepagents-acp"],
    installUrl: "https://docs.langchain.com/oss/javascript/deepagents/overview",
  },
  {
    id: "factory-droid",
    name: "Factory Droid",
    description: "Factory's software engineering agent",
    command: "droid",
    args: ["exec", "--output-format", "acp"],
    installUrl: "https://docs.factory.ai/cli/getting-started/overview",
  },
  {
    id: "fast-agent",
    name: "fast-agent",
    description: "Build and interact with sophisticated Agents and Workflows",
    command: "fast-agent-acp",
    args: [],
    installUrl: "https://fast-agent.ai/",
  },
  {
    id: "grok",
    name: "Grok",
    description: "xAI Grok CLI coding agent",
    command: "grok",
    args: ["--acp"],
    installUrl: "https://github.com/xai-org/grok-cli",
  },
  {
    id: "junie",
    name: "Junie",
    description: "JetBrains Junie CLI coding agent",
    command: "junie",
    args: ["--acp=true"],
    installUrl: "https://junie.jetbrains.com/docs/junie-cli.html",
  },
  {
    id: "kilo",
    name: "Kilo",
    description: "Kilo Code CLI coding agent",
    command: "kilo",
    args: ["acp"],
    installUrl: "https://kilo.ai/cli",
  },
  {
    id: "minimax-code",
    name: "MiniMax Code",
    description: "MiniMax CLI coding agent",
    command: "mmx",
    args: ["acp"],
    installUrl: "https://platform.minimaxi.com/",
  },
  {
    id: "mistral-vibe",
    name: "Mistral Vibe",
    description: "Mistral AI's open-source CLI coding assistant",
    command: "vibe-acp",
    args: [],
    installUrl: "https://github.com/mistralai/mistral-vibe",
  },
  {
    id: "qoder",
    name: "Qoder",
    description: "Qoder CLI coding agent",
    command: "qodercli",
    args: ["--acp"],
    installUrl: "https://qoder.com/cli",
  },
  {
    id: "traecli",
    name: "TRAE CLI",
    description: "ByteDance TRAE CLI coding agent",
    command: "traecli",
    args: ["acp", "serve"],
    installUrl: "https://www.trae.ai/",
  },
  {
    id: "vtcode",
    name: "VT Code",
    description: "Rust-based terminal coding agent",
    command: "vtcode",
    args: ["acp"],
    installUrl: "https://github.com/vinhnx/vtcode",
  },
  ] as const
).map((entry) => ({ ...entry, id: brand<AgentPresetId>(entry.id) }));

const ACP_CATALOG_MAP = new Map<AgentPresetId, AcpCatalogTemplate>(
  ACP_AGENT_CATALOG.map((entry) => [entry.id, entry]),
);

export function findAcpCatalogTemplate(id: AgentPresetId): AcpCatalogTemplate | undefined {
  return ACP_CATALOG_MAP.get(id);
}

async function isExecutable(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    if (!info.isFile()) return false;
    await access(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function isCommandOnPath(command: string): Promise<boolean> {
  if (!command) return false;
  if (isAbsolute(command) || command.includes("/") || command.includes("\\")) {
    return isExecutable(command);
  }
  const pathDirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  const extensions =
    process.platform === "win32"
      ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean)
      : [""];

  for (const dir of pathDirs) {
    for (const ext of extensions) {
      if (await isExecutable(join(dir, `${command}${ext}`))) {
        return true;
      }
    }
  }
  return false;
}

export async function resolveAcpCatalog(): Promise<readonly AcpCatalogEntry[]> {
  const uniqueCommands = [...new Set(ACP_AGENT_CATALOG.map((entry) => entry.command))];
  const availability = new Map(
    await Promise.all(
      uniqueCommands.map(async (cmd) => [cmd, await isCommandOnPath(cmd)] as const),
    ),
  );

  return ACP_AGENT_CATALOG.map((entry) => {
    const icon = getAcpCatalogIcon(entry.id);
    return {
      id: entry.id,
      name: entry.name,
      description: entry.description,
      icon,
      command: entry.command,
      args: entry.args,
      env: entry.env,
      permissionMode: entry.permissionMode ?? "ask",
      installUrl: entry.installUrl,
      available: availability.get(entry.command) ?? false,
    };
  });
}

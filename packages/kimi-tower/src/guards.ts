import { isAbsolute, relative, resolve } from "node:path";
import { TextBlock, ToolResultErrorMessage, ToolResultMessage, type ToolCallBlock } from "@harness/llm";

function isWithinDir(candidate: string, base: string): boolean {
  const rel = relative(resolve(base), resolve(candidate));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function parseJsonObject(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export function checkTowerBashGuard(command: string): string | undefined {
  const normalized = command.trim();
  if (/\.tower\/comms\b/.test(normalized) && /(>|>>|\brm\b|\bmv\b|\bcp\b|\btee\b|\bsed\s+-i\b|\btouch\b|\bmkdir\b)/.test(normalized)) {
    return "Blocked by tower guard: do not modify .tower/comms/ directly with Bash. Use TowerExec (tower.*) instead.";
  }
  if (/\brm\b[^\n]*\.tower\b/.test(normalized) || /\bgit\s+(clean|reset)\b[^\n]*\.tower\b/.test(normalized)) {
    return "Blocked by tower guard: destructive commands targeting .tower/ are forbidden. Use tower.teardown via TowerExec.";
  }
  return undefined;
}

export function checkTowerWorkerToolGuard(input: {
  readonly call: ToolCallBlock;
  readonly repoRoot: string;
  readonly assignedWorktree?: string;
  readonly kind: "worker" | "reviewer";
}): string | undefined {
  const { call, repoRoot, assignedWorktree, kind } = input;
  if (call.name === "Write" || call.name === "Edit") {
    if (kind === "reviewer") {
      return `Blocked by tower guard: reviewers are read-only and cannot call ${call.name}.`;
    }
    const args = parseJsonObject(call.arguments);
    const rawPath = typeof args?.["file_path"] === "string" ? args["file_path"] : typeof args?.["path"] === "string" ? args["path"] : undefined;
    if (rawPath) {
      const baseCwd = assignedWorktree ?? repoRoot;
      const abs = isAbsolute(rawPath) ? resolve(rawPath) : resolve(baseCwd, rawPath);
      const commsDir = resolve(repoRoot, ".tower", "comms");
      if (isWithinDir(abs, commsDir)) {
        return "Blocked by tower guard: never write or edit files under .tower/comms/ directly; use TowerExec (tower.*).";
      }
      if (assignedWorktree && !isWithinDir(abs, assignedWorktree)) {
        return `Blocked by tower guard: worker may only modify files inside its assigned worktree (${assignedWorktree}).`;
      }
    }
  }
  if (call.name === "Bash") {
    const args = parseJsonObject(call.arguments);
    const cmd = typeof args?.["command"] === "string" ? args["command"] : "";
    return checkTowerBashGuard(cmd);
  }
  return undefined;
}

export function checkMainTowerToolGuard(call: ToolCallBlock, repoRoot: string): string | undefined {
  if (call.name === "TodoList") {
    return "Blocked by tower mode: mission tracking lives in tower.plan / tower.mission / tower.status (via TowerExec), not TodoList.";
  }
  if (call.name === "AgentSwarm") {
    return "Blocked by tower mode: parallel delegation belongs to tower.spawn (via TowerExec), not AgentSwarm.";
  }
  if (call.name === "Write" || call.name === "Edit") {
    const args = parseJsonObject(call.arguments);
    const rawPath = typeof args?.["file_path"] === "string" ? args["file_path"] : typeof args?.["path"] === "string" ? args["path"] : undefined;
    if (rawPath) {
      const abs = isAbsolute(rawPath) ? resolve(rawPath) : resolve(repoRoot, rawPath);
      if (isWithinDir(abs, resolve(repoRoot, ".tower", "comms"))) {
        return "Blocked by tower guard: never edit .tower/comms/ directly; use TowerExec (tower.*).";
      }
    }
  }
  if (call.name === "Bash") {
    const args = parseJsonObject(call.arguments);
    const cmd = typeof args?.["command"] === "string" ? args["command"] : "";
    return checkTowerBashGuard(cmd);
  }
  return undefined;
}

export function towerGuardDenialResult(call: ToolCallBlock, reason: string): ToolResultMessage {
  return ToolResultErrorMessage.create({
    toolCallId: call.id,
    toolName: call.name,
    content: [TextBlock.create({ text: reason })],
  });
}

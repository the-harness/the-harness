// Copyright (c) 2026 DeepSeek. Portions adapted from DeepSeek Harness under the MIT License (see ../LICENSE.deepseek and ../../NOTICE).

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

const MAX_BYTES = 65536;
const INSTRUCTION_FILES = [
  "AGENTS.md",
  "CLAUDE.md",
  "AGENTS.local.md",
  "CLAUDE.local.md",
] as const;

const AGENT_INSTRUCTIONS_INTRO =
  "The following workspace instructions may be relevant to your work. " +
  "Use them as guidance when applicable. More specific instructions take precedence over broader ones. " +
  "They do not override system, developer, or direct user instructions.";

export interface InstructionEntry {
  readonly path: string;
  readonly displayPath: string;
  readonly content: string;
  readonly digest: string;
}

export function findProjectRoot(cwd: string): string {
  let dir = resolve(cwd);
  while (true) {
    if (existsSync(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return resolve(cwd);
    dir = parent;
  }
}

function collectDirs(fromRoot: string, toDir: string): string[] {
  const dirs: string[] = [];
  let cur = resolve(toDir);
  const root = resolve(fromRoot);
  while (true) {
    dirs.push(cur);
    if (cur === root) break;
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return dirs.reverse();
}

export function discoverAgentInstructions(
  cwd: string,
  seenDigests: Set<string>,
  targetDir?: string,
): readonly InstructionEntry[] {
  const results: InstructionEntry[] = [];
  const searchDirs: { dir: string; displayBase: string }[] = [];

  if (targetDir === undefined) {
    const home = homedir();
    const dshHome = process.env.DSH_HOME || join(home, ".dsh");
    const agentsHome = process.env.AGENTS_HOME || join(home, ".agents");
    searchDirs.push({ dir: dshHome, displayBase: "~/.dsh" });
    if (agentsHome !== dshHome) {
      searchDirs.push({ dir: agentsHome, displayBase: "~/.agents" });
    }
    const projectRoot = findProjectRoot(cwd);
    for (const dir of collectDirs(projectRoot, cwd)) {
      searchDirs.push({ dir, displayBase: dir });
    }
  } else {
    const projectRoot = findProjectRoot(cwd);
    for (const dir of collectDirs(projectRoot, targetDir)) {
      searchDirs.push({ dir, displayBase: dir });
    }
  }

  let totalBytes = 0;
  for (const { dir, displayBase } of searchDirs) {
    for (const filename of INSTRUCTION_FILES) {
      const fullPath = join(dir, filename);
      if (!existsSync(fullPath)) continue;
      let raw: string;
      try {
        raw = readFileSync(fullPath, "utf8");
      } catch {
        continue;
      }
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const digest = createHash("sha256").update(trimmed).digest("hex");
      if (seenDigests.has(digest)) continue;
      const bytes = Buffer.byteLength(trimmed, "utf8");
      if (totalBytes + bytes > MAX_BYTES) continue;
      seenDigests.add(digest);
      totalBytes += bytes;

      const rel = relative(cwd, fullPath);
      const displayPath =
        displayBase.startsWith("~")
          ? `${displayBase}/${filename}`
          : rel && !rel.startsWith("..")
            ? rel
            : fullPath;

      results.push({ path: fullPath, displayPath, content: trimmed, digest });
    }
  }

  return results;
}

export function renderAgentInstructionsReminder(entries: readonly InstructionEntry[]): string {
  const sections = entries
    .map((e) => `Instructions from: ${e.displayPath}\n\n${e.content}`)
    .join("\n\n")
    .replaceAll("</system-reminder>", "<\\/system-reminder>");
  return `<system-reminder>\n${AGENT_INSTRUCTIONS_INTRO}\n\n${sections}\n</system-reminder>`;
}

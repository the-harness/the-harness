// Copyright (c) 2026 Moonshot AI. Portions adapted from Kimi Code under the MIT License (see ../LICENSE.kimi and ../../NOTICE).

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { BuiltinSkillSource, ProjectSkillSource, type Skill, UserSkillSource } from "@harness/skills";

const LIST_DIR_ROOT_WIDTH = 30;
const LIST_DIR_CHILD_WIDTH = 10;

export const KIMI_BRAND_HOME = ".kimi-code";

export function getOsKind(): string {
  switch (process.platform) {
    case "darwin":
      return "macOS";
    case "win32":
      return "Windows";
    case "linux":
      return "Linux";
    default:
      return process.platform;
  }
}

export function getShellInfo(): { readonly name: string; readonly path: string } {
  const path = process.env.SHELL || (process.platform === "win32" ? "cmd.exe" : "/bin/bash");
  return { name: basename(path, process.platform === "win32" ? ".exe" : ""), path };
}

/** Matches Kimi Code: git work tree root, or the working directory otherwise. */
export function findProjectRoot(cwd: string): string {
  let current = resolve(cwd);
  while (true) {
    if (existsSync(join(current, ".git"))) return current;
    const parent = dirname(current);
    if (parent === current) return resolve(cwd);
    current = parent;
  }
}

interface Entry {
  readonly name: string;
  readonly isDir: boolean;
}

function collectEntries(dir: string, maxWidth: number): {
  entries: Entry[];
  total: number;
  readable: boolean;
} {
  let names: import("node:fs").Dirent[];
  try {
    names = readdirSync(dir, { withFileTypes: true });
  } catch {
    return { entries: [], total: 0, readable: false };
  }
  const all: Entry[] = names.map((entry) => ({ name: entry.name, isDir: entry.isDirectory() }));
  all.sort((left, right) => {
    if (left.isDir !== right.isDir) return left.isDir ? -1 : 1;
    return left.name.localeCompare(right.name);
  });
  return { entries: all.slice(0, maxWidth), total: all.length, readable: true };
}

/** Directory tree: up to 30 root entries and 10 nested entries; hidden directories are not expanded. */
export function listDirectory(dir: string, collapseHiddenDirs = false): string {
  const root = collectEntries(dir, LIST_DIR_ROOT_WIDTH);
  if (!root.readable) return "[not readable]";
  const remaining = root.total - root.entries.length;

  const children = root.entries.map((entry) =>
    entry.isDir && !(collapseHiddenDirs && entry.name.startsWith("."))
      ? collectEntries(join(dir, entry.name), LIST_DIR_CHILD_WIDTH)
      : undefined,
  );

  const lines: string[] = [];
  for (let i = 0; i < root.entries.length; i++) {
    const entry = root.entries[i]!;
    const isLast = i === root.entries.length - 1 && remaining === 0;
    const connector = isLast ? "└── " : "├── ";
    if (!entry.isDir) {
      lines.push(`${connector}${entry.name}`);
      continue;
    }
    lines.push(`${connector}${entry.name}/`);
    const child = children[i];
    if (child === undefined) continue;
    const childPrefix = isLast ? "    " : "│   ";
    if (!child.readable) {
      lines.push(`${childPrefix}└── [not readable]`);
      continue;
    }
    const childRemaining = child.total - child.entries.length;
    for (let j = 0; j < child.entries.length; j++) {
      const item = child.entries[j]!;
      const childIsLast = j === child.entries.length - 1 && childRemaining === 0;
      lines.push(
        `${childPrefix}${childIsLast ? "└── " : "├── "}${item.name}${item.isDir ? "/" : ""}`,
      );
    }
    if (childRemaining > 0) lines.push(`${childPrefix}└── ... and ${childRemaining} more`);
  }
  if (remaining > 0) lines.push(`└── ... and ${remaining} more entries`);
  return lines.length > 0 ? lines.join("\n") : "(empty directory)";
}

function readInstructionFile(path: string): { readonly path: string; readonly content: string } | undefined {
  try {
    const content = readFileSync(path, "utf-8").trim();
    return content.length > 0 ? { path, content } : undefined;
  } catch {
    return undefined;
  }
}

function firstInstructionFile(
  candidates: readonly string[],
): { readonly path: string; readonly content: string } | undefined {
  for (const candidate of candidates) {
    const file = readInstructionFile(candidate);
    if (file !== undefined) return file;
  }
  return undefined;
}

function instructionFilesInDir(dir: string): readonly string[] {
  return [join(dir, KIMI_BRAND_HOME, "AGENTS.md"), join(dir, "AGENTS.md"), join(dir, "agents.md")];
}

function dirsRootToLeaf(cwd: string, projectRoot: string): string[] {
  const dirs: string[] = [];
  let current = resolve(cwd);
  const root = resolve(projectRoot);
  while (true) {
    dirs.push(current);
    if (current === root) break;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return dirs.toReversed();
}

/** Kimi Code AGENTS.md discovery order: brand dir, generic dir, then project root down to working directory. */
export function loadAgentsMd(cwd: string, brandHome: string): string {
  const files: string[] = [];
  const collect = (file: { readonly path: string; readonly content: string } | undefined): void => {
    if (file !== undefined) files.push(`<!-- From: ${file.path} -->\n${file.content}`);
  };

  collect(readInstructionFile(join(brandHome, "AGENTS.md")));
  const home = homedir();
  collect(
    firstInstructionFile([join(home, ".agents", "AGENTS.md"), join(home, ".agents", "agents.md")]),
  );

  const projectRoot = findProjectRoot(cwd);
  for (const dir of dirsRootToLeaf(cwd, projectRoot)) {
    collect(firstInstructionFile(instructionFilesInDir(dir)));
  }
  return files.join("\n\n");
}

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const LISTING_DESC_MAX = 250;

function truncateDescription(value: string): string {
  if (value.length <= LISTING_DESC_MAX) return value;
  let length = 0;
  let result = "";
  for (const { segment } of graphemeSegmenter.segment(value)) {
    if (length + segment.length > LISTING_DESC_MAX - 3) break;
    result += segment;
    length += segment.length;
  }
  return `${result}...`;
}

/** Kimi Code skill listing: Project skills first, then User skills, with skill root directories. */
export function renderSkillListing(
  skills: readonly Skill[],
  options: { readonly roots: readonly string[] },
): string {
  const modelSkills = skills.filter((skill) => !skill.disableModelInvocation);
  if (modelSkills.length === 0) return "";
  const sorted = [...modelSkills].sort((left, right) => left.name.localeCompare(right.name));
  const groups: ReadonlyArray<{ readonly label: string; readonly match: (skill: Skill) => boolean }> =
    [
      { label: "Project", match: (skill) => skill.source instanceof ProjectSkillSource },
      { label: "User", match: (skill) => skill.source instanceof UserSkillSource },
      {
        label: "Extra",
        match: (skill) =>
          !(skill.source instanceof ProjectSkillSource) &&
          !(skill.source instanceof UserSkillSource) &&
          !(skill.source instanceof BuiltinSkillSource),
      },
      { label: "Built-in", match: (skill) => skill.source instanceof BuiltinSkillSource },
    ];
  const lines: string[] = ["DISREGARD any earlier skill listings. Current available skills:"];
  for (const group of groups) {
    const members = sorted.filter(group.match);
    if (members.length === 0) continue;
    lines.push(`### ${group.label}`);
    for (const skill of members) {
      lines.push(`- ${skill.name}: ${truncateDescription(skill.description)}`);
      if (skill.whenToUse) {
        lines.push(`  When to use: ${skill.whenToUse}`);
      }
    }
  }
  if (options.roots.length > 0) {
    lines.push("### Skill roots", ...options.roots.map((root) => `- \`${root}\``));
  }
  return lines.join("\n");
}

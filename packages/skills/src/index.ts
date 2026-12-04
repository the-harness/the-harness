import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { CwdService } from "@harness/cwd";
import { inject } from "@harness/di";
import { type HookAnchor, HookSlot } from "@harness/hooks";
import { ExtensibleVariants, variant } from "@harness/variants";

export abstract class SkillSource extends ExtensibleVariants {
  formatName?(name: string): string;
  instructions?(): string | undefined;
}

@variant("core:skills:source-user")
export class UserSkillSource extends SkillSource {}

@variant("core:skills:source-project")
export class ProjectSkillSource extends SkillSource {}

@variant("core:skills:source-extra")
export class ExtraSkillSource extends SkillSource {}

@variant("core:skills:source-builtin")
export class BuiltinSkillSource extends SkillSource {}

export interface SkillRoot {
  readonly directory: string;
  readonly source: SkillSource;
}

export interface Skill {
  readonly name: string;
  readonly description: string;
  readonly location: string;
  readonly source: SkillSource;
  readonly whenToUse?: string;
  readonly disableModelInvocation?: boolean;
}

export function stripFrontmatter(content: string): string {
  const normalized = content.replace(/^\uFEFF/, "");
  const match = normalized.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/);
  return match ? normalized.slice(match[0].length) : normalized;
}

export function parseFrontmatter(content: string): Record<string, string> {
  const normalized = content.replace(/^\uFEFF/, "");
  const match = normalized.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return {};
  const fields: Record<string, string> = {};
  const lines = match[1]!.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s*#/.test(line) || line.trim() === "") continue;
    const colon = line.indexOf(":");
    if (colon <= 0 || /^\s/.test(line)) continue;
    const key = line.slice(0, colon).trim();
    const rawValue = line.slice(colon + 1).trim();
    if (rawValue === "|" || rawValue === ">") {
      const blockLines: string[] = [];
      while (i + 1 < lines.length && /^[ \t]+/.test(lines[i + 1]!)) {
        i++;
        blockLines.push(lines[i]!.trim());
      }
      const joined = blockLines.join(rawValue === "|" ? "\n" : " ").trim();
      if (key && joined) fields[key] = joined;
      continue;
    }
    const value = rawValue.replace(/^["']|["']$/g, "");
    if (key && value) fields[key] = value;
  }
  return fields;
}

function loadSkillFile(
  filePath: string,
  fallbackName: string,
  source: SkillSource,
): Skill | undefined {
  try {
    const content = readFileSync(filePath, "utf-8");
    const fm = parseFrontmatter(content);
    const description = fm.description;
    if (!description) return undefined;
    const disableModelInvocation = fm["disable-model-invocation"] === "true";
    const whenToUse = fm["when-to-use"] || fm["when_to_use"];
    return {
      name: fm.name || fallbackName,
      description,
      location: filePath,
      source,
      whenToUse: whenToUse || undefined,
      disableModelInvocation: disableModelInvocation || undefined,
    };
  } catch {
    return undefined;
  }
}

function tryRealpath(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    return resolve(target);
  }
}

function collectAncestorAgentsDirs(cwd: string, userAgentsDir: string): SkillRoot[] {
  const resolvedCwd = resolve(cwd);
  const resolvedUserAgents = tryRealpath(userAgentsDir);
  const chain: string[] = [];
  let current = resolvedCwd;
  let foundGit = false;
  while (true) {
    chain.push(current);
    if (existsSync(join(current, ".git"))) {
      foundGit = true;
      break;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  const dirs = foundGit ? chain.reverse() : [resolvedCwd];
  const roots: SkillRoot[] = [];
  for (const dir of dirs) {
    const candidate = join(dir, ".agents", "skills");
    if (tryRealpath(candidate) !== resolvedUserAgents) {
      roots.push({ directory: candidate, source: ProjectSkillSource.create() });
    }
  }
  return roots;
}

function addSkill(out: Map<string, Skill>, skill: Skill | undefined, source: SkillSource): void {
  if (!skill) return;
  const name = source.formatName ? source.formatName(skill.name) : skill.name;
  out.set(name, name === skill.name ? skill : { ...skill, name });
}

function scanSkillsDir(root: SkillRoot, out: Map<string, Skill>): void {
  const dir = root.directory;
  if (!existsSync(dir)) return;
  const rootSkill = join(dir, "SKILL.md");
  if (existsSync(rootSkill)) {
    addSkill(out, loadSkillFile(rootSkill, basename(dir), root.source), root.source);
    return;
  }
  let entries: string[];
  try {
    entries = readdirSync(dir).sort();
  } catch {
    return;
  }
  const flatFiles: string[] = [];
  const subDirs: string[] = [];
  for (const entry of entries) {
    if (entry.startsWith(".") || entry === "node_modules") continue;
    const fullPath = join(dir, entry);
    let stat;
    try {
      stat = statSync(fullPath);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      subDirs.push(entry);
    } else if (stat.isFile() && entry.endsWith(".md")) {
      flatFiles.push(entry);
    }
  }
  for (const entry of flatFiles) {
    addSkill(out, loadSkillFile(join(dir, entry), basename(entry, ".md"), root.source), root.source);
  }
  for (const entry of subDirs) {
    const skillFile = join(dir, entry, "SKILL.md");
    if (existsSync(skillFile)) {
      addSkill(out, loadSkillFile(skillFile, entry, root.source), root.source);
    }
  }
}

export class SkillsService {
  readonly #cwdService = inject(CwdService);

  readonly hooks = {
    roots: new HookSlot<string, readonly SkillRoot[]>(),
  };

  readonly anchors: {
    readonly user: HookAnchor;
    readonly project: HookAnchor;
  };

  constructor() {
    const userAgentsDir = () => join(homedir(), ".agents", "skills");
    const userAnchor = this.hooks.roots.use((_, next) => [
      { directory: userAgentsDir(), source: UserSkillSource.create() },
      ...next(),
    ]);
    const projectAnchor = this.hooks.roots.use(
      (targetCwd, next) => [...collectAncestorAgentsDirs(targetCwd, userAgentsDir()), ...next()],
      { after: userAnchor },
    );
    this.anchors = { user: userAnchor, project: projectAnchor };
  }

  useRoot(dir: string, source: SkillSource = ExtraSkillSource.create()): HookAnchor {
    const resolved = resolve(dir);
    return this.hooks.roots.use((_, next) => [{ directory: resolved, source }, ...next()]);
  }

  roots(cwd: string = this.#cwdService.cwd): SkillRoot[] {
    const raw = this.hooks.roots.run(cwd, () => []);
    const deduped = new Map<string, SkillRoot>();
    for (const root of raw) {
      const resolved = resolve(root.directory);
      const key = tryRealpath(resolved);
      deduped.delete(key);
      deduped.set(key, { directory: resolved, source: root.source });
    }
    return [...deduped.values()];
  }

  discover(cwd?: string): Skill[] {
    const skills = new Map<string, Skill>();
    for (const root of this.roots(cwd)) {
      scanSkillsDir(root, skills);
    }
    return [...skills.values()];
  }

  get(name: string): Skill | undefined {
    return this.discover().find((skill) => skill.name === name);
  }

  expand(name: string, args?: string): string | null {
    const skill = this.get(name);
    if (!skill) return null;
    let raw = "";
    try {
      raw = readFileSync(skill.location, "utf-8");
    } catch {
      return null;
    }
    const body = stripFrontmatter(raw).trim();
    const baseDir = dirname(skill.location);
    const skillBlock = `<skill name="${skill.name}" location="${skill.location}">\nReferences are relative to ${baseDir}.\n\n${body}\n</skill>`;
    const trimmedArgs = args?.trim();
    return trimmedArgs ? `${skillBlock}\n\n${trimmedArgs}` : skillBlock;
  }
}

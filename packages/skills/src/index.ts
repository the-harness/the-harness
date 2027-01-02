import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { CwdService } from "@harness/cwd";
import { inject, onServiceInit } from "@harness/di";
import { FsService, OsFsPath, type FsDirEntry, type FsPath } from "@harness/fs";
import { HarnessIdentityService } from "@harness/harness-identity";
import type { HarnessId } from "@harness/harness-identity/types";
import { HookSlot } from "@harness/hooks";
import { TextBlock } from "@harness/llm";
import { effectScope, onScopeDispose, shallowRef, watch, type Ref } from "reactivity";
import { SkillMessage } from "./message.ts";
import {
  BuiltinSkillSource,
  ExtraSkillSource,
  ProjectSkillSource,
  SkillSource,
  UserSkillSource,
  type Skill,
  type SkillRoot,
} from "./types.ts";

export {
  BuiltinSkillSource,
  ExtraSkillSource,
  ProjectSkillSource,
  SkillSource,
  UserSkillSource,
  type Skill,
  type SkillRoot,
} from "./types.ts";

export { SkillMessage } from "./message.ts";

const textDecoder = new TextDecoder();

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

function parseSkillContent(
  content: string,
  filePath: FsPath,
  fallbackName: string,
  source: SkillSource,
): Skill | undefined {
  const fm = parseFrontmatter(content);
  if (!fm.description) return undefined;
  const whenToUse = fm["when-to-use"] || fm["when_to_use"];
  return {
    name: fm.name || fallbackName,
    description: fm.description,
    path: filePath,
    source,
    whenToUse: whenToUse || undefined,
    disableModelInvocation: fm["disable-model-invocation"] === "true" || undefined,
  };
}

function tryRealpath(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    return resolve(target);
  }
}

function skillSourceOrder(source: SkillSource): number {
  if (source instanceof BuiltinSkillSource) return 0;
  if (source instanceof UserSkillSource) return 1;
  if (source instanceof ProjectSkillSource) return 2;
  return 3;
}

function collectAncestorAgentsDirs(
  cwd: string,
  userAgentsDir: string,
  harnessId: HarnessId,
): SkillRoot[] {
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
      roots.push({
        directory: OsFsPath.create({ harnessId, path: candidate }),
        source: ProjectSkillSource.create(),
      });
    }
  }
  return roots;
}

function addSkill(out: Map<string, Skill>, skill: Skill | undefined, source: SkillSource): void {
  if (!skill) return;
  const name = source.formatName ? source.formatName(skill.name) : skill.name;
  out.set(name, name === skill.name ? skill : { ...skill, name });
}

function joinPath(path: FsPath, segment: string): FsPath {
  const joinable = path as FsPath & { join?(...segments: readonly string[]): FsPath };
  if (typeof joinable.join === "function") return joinable.join(segment);
  throw new Error(`FsPath does not support join(): ${path.display}`);
}

export class SkillsService {
  private readonly cwdService = inject(CwdService);
  private readonly fs = inject(FsService);
  private readonly identity = inject(HarnessIdentityService);
  private readonly _current = shallowRef<readonly Skill[]>([]);
  private refreshChain: Promise<readonly Skill[]> = Promise.resolve([]);

  readonly hooks = {
    roots: new HookSlot<OsFsPath, readonly SkillRoot[]>(),
  };

  get current(): Readonly<Ref<readonly Skill[]>> {
    return this._current;
  }

  constructor() {
    const userAgentsDir = () => join(homedir(), ".agents", "skills");
    this.hooks.roots.use((_, next) => [
      {
        directory: OsFsPath.create({ harnessId: this.identity.id, path: userAgentsDir() }),
        source: UserSkillSource.create(),
      },
      ...next(),
    ]);
    this.hooks.roots.use((targetCwd, next) => [
      ...collectAncestorAgentsDirs(targetCwd.path, userAgentsDir(), this.identity.id),
      ...next(),
    ]);
    const watchScope = effectScope();
    onScopeDispose(() => watchScope.stop());
    onServiceInit(async () => {
      watchScope.run(() => {
        watch(
          () => this.roots().map((root) => root.directory),
          (rootPaths, _, onCleanup) => {
            const controller = new AbortController();
            onCleanup(() => controller.abort());
            void this.watchRoots(rootPaths, controller.signal);
            void this.refresh();
          },
          { immediate: true },
        );
      });
      await this.refresh();
    });
  }

  private async watchRoots(rootPaths: readonly FsPath[], signal: AbortSignal): Promise<void> {
    const targets: Array<{ readonly path: FsPath; readonly recursive: boolean }> = [];
    for (const path of rootPaths) {
      if (signal.aborted) return;
      try {
        if ((await this.fs.capabilities(path, signal)).watch) {
          targets.push({ path, recursive: true });
        }
      } catch {
        continue;
      }
    }
    if (targets.length === 0 || signal.aborted) return;
    try {
      for await (const _event of this.fs.watch(targets, signal)) {
        if (signal.aborted) break;
        void this.refresh();
      }
    } catch {
      // Ignore watch abort or teardown errors
    }
  }

  useRoot(directory: FsPath, source: SkillSource = ExtraSkillSource.create()): void {
    this.hooks.roots.use((_, next) => [{ directory, source }, ...next()]);
  }

  roots(): SkillRoot[] {
    const targetCwd = OsFsPath.create({
      harnessId: this.identity.id,
      path: resolve(this.cwdService.cwd),
    });
    const raw = [...this.hooks.roots.run(targetCwd, () => [])].sort(
      (a, b) => skillSourceOrder(a.source) - skillSourceOrder(b.source),
    );
    const deduped = new Map<string, SkillRoot>();
    for (const root of raw) {
      const key = root.directory instanceof OsFsPath ? tryRealpath(root.directory.path) : root.directory.key;
      deduped.delete(key);
      deduped.set(key, root);
    }
    return [...deduped.values()];
  }

  private async readText(path: FsPath): Promise<string> {
    return textDecoder.decode((await this.fs.read(path)).bytes);
  }

  private async loadSkillFile(filePath: FsPath, fallbackName: string, source: SkillSource): Promise<Skill | undefined> {
    try {
      return parseSkillContent(await this.readText(filePath), filePath, fallbackName, source);
    } catch {
      return undefined;
    }
  }

  private async scanSkillsRoot(root: SkillRoot, out: Map<string, Skill>): Promise<void> {
    let entries: readonly FsDirEntry<FsPath>[];
    try {
      entries = [...(await this.fs.readDir(root.directory)).entries].sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    const rootSkill = entries.find((e) => e.name === "SKILL.md" && e.type === "file");
    if (rootSkill) {
      addSkill(out, await this.loadSkillFile(rootSkill.path, root.directory.basename, root.source), root.source);
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      if (entry.type === "file" && entry.name.endsWith(".md")) {
        addSkill(out, await this.loadSkillFile(entry.path, basename(entry.name, ".md"), root.source), root.source);
      } else if (entry.type === "directory") {
        addSkill(out, await this.loadSkillFile(joinPath(entry.path, "SKILL.md"), entry.name, root.source), root.source);
      }
    }
  }

  async discover(): Promise<Skill[]> {
    const skills = new Map<string, Skill>();
    for (const root of this.roots()) {
      await this.scanSkillsRoot(root, skills);
    }
    const result = [...skills.values()];
    this._current.value = result;
    return result;
  }

  refresh(): Promise<readonly Skill[]> {
    const next = this.refreshChain.then(async () => {
      const discovered = await this.discover();
      this._current.value = discovered;
      return discovered;
    });
    this.refreshChain = next.catch(() => this._current.value);
    return next;
  }

  async get(name: string): Promise<Skill | undefined> {
    return (await this.discover()).find((skill) => skill.name === name);
  }

  async createMessage(name: string, args?: string): Promise<SkillMessage | null> {
    const skill = await this.get(name);
    if (!skill) return null;
    let raw: string;
    try {
      raw = await this.readText(skill.path);
    } catch {
      return null;
    }
    const body = stripFrontmatter(raw).trim();
    const baseDir = joinPath(skill.path, "..").display;
    const skillBlock = `<skill name="${skill.name}" location="${skill.path.display}">\nReferences are relative to ${baseDir}.\n\n${body}\n</skill>`;
    return SkillMessage.create({
      name: skill.name,
      args: args?.trim() || undefined,
      content: [TextBlock.create({ text: skillBlock })],
    });
  }

  async expand(name: string, args?: string): Promise<string | null> {
    const message = await this.createMessage(name, args);
    if (!message) return null;
    const skillBlock = (message.content[0] as TextBlock).text;
    const trimmedArgs = args?.trim();
    return trimmedArgs ? `${skillBlock}\n\n${trimmedArgs}` : skillBlock;
  }
}

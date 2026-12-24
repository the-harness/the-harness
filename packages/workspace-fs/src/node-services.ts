import * as fs from "node:fs/promises";
import * as path from "node:path";
import { InvalidOsPathError, normalizeOsPathString } from "@harness/fs/types";
import { NodeFsError } from "@harness/fs-node/errors";
import { getCurrentScope, onScopeDispose } from "reactivity";
import type { NodeReadDirResult, NodeSearchFilesResult, NodeWorkspaceEntry } from "./node-rpc.ts";

const MAX_DIR_ENTRIES = 2000;
const MAX_SEARCH_RESULTS = 200;
const ALWAYS_IGNORED = new Set([".git", "node_modules", ".DS_Store"]);

interface GitignoreRule {
  readonly pattern: string;
  readonly negated: boolean;
  readonly dirOnly: boolean;
  readonly regex: RegExp;
}

type GitignoreCache = Map<string, { readonly mtimeMs: number; readonly rules: GitignoreRule[] }>;

function globToRegex(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, ".*")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]");
  return new RegExp(`(^|/)${escaped}(/|$)`);
}

async function loadGitignoreRules(cache: GitignoreCache, root: string): Promise<GitignoreRule[]> {
  const ignorePath = path.join(root, ".gitignore");
  try {
    const stat = await fs.stat(ignorePath);
    const cached = cache.get(root);
    if (cached && cached.mtimeMs === stat.mtimeMs) {
      return cached.rules;
    }
    const raw = await fs.readFile(ignorePath, "utf-8");
    const rules: GitignoreRule[] = [];
    for (const rawLine of raw.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const negated = line.startsWith("!");
      let body = negated ? line.slice(1) : line;
      const dirOnly = body.endsWith("/");
      if (dirOnly) body = body.slice(0, -1);
      body = body.replace(/^\/+/, "");
      if (!body) continue;
      rules.push({
        pattern: body,
        negated,
        dirOnly,
        regex: globToRegex(body),
      });
    }
    cache.set(root, { mtimeMs: stat.mtimeMs, rules });
    return rules;
  } catch {
    cache.delete(root);
    return [];
  }
}

function isIgnoredByRules(relativePath: string, isDir: boolean, rules: GitignoreRule[]): boolean {
  const parts = relativePath.split("/");
  if (parts.some((part) => ALWAYS_IGNORED.has(part))) {
    return true;
  }
  let ignored = false;
  for (const rule of rules) {
    if (rule.dirOnly && !isDir) continue;
    if (rule.regex.test(relativePath)) {
      ignored = !rule.negated;
    }
  }
  return ignored;
}

function mapNodeFsError(error: unknown): never {
  if (error instanceof NodeFsError) throw error;
  if (error instanceof InvalidOsPathError) {
    throw new NodeFsError({ kind: "invalid-path", message: error.message }, { cause: error });
  }
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  const message = error instanceof Error ? error.message : String(error);
  switch (code) {
    case "ENOENT":
      throw new NodeFsError({ kind: "not-found", message }, { cause: error });
    case "EACCES":
    case "EPERM":
      throw new NodeFsError({ kind: "permission", message }, { cause: error });
    case "ENOTDIR":
    case "EISDIR":
      throw new NodeFsError({ kind: "invalid-path", message }, { cause: error });
    default:
      throw error;
  }
}

export class WorkspaceBrowseService {
  private readonly platform: "posix" | "win32" = process.platform === "win32" ? "win32" : "posix";
  private readonly gitignoreCache: GitignoreCache = new Map();
  private readonly lifetime = new AbortController();

  constructor() {
    if (getCurrentScope()) {
      onScopeDispose(() => {
        this.lifetime.abort();
        this.gitignoreCache.clear();
      });
    }
  }

  private resolveDir(
    root: string,
    dir: string,
  ): { readonly absRoot: string; readonly absDir: string; readonly relative: string } {
    this.lifetime.signal.throwIfAborted();
    let normalizedRoot: string;
    let normalizedDir: string;
    try {
      normalizedRoot = normalizeOsPathString(this.platform, root);
      normalizedDir = normalizeOsPathString(this.platform, dir);
    } catch (error) {
      mapNodeFsError(error);
    }
    const absRoot = path.resolve(normalizedRoot);
    const absDir = path.resolve(normalizedDir);
    const relative = path.relative(absRoot, absDir);
    if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw new NodeFsError({
        kind: "invalid-path",
        message: `Directory escapes workspace root: ${dir}`,
      });
    }
    return { absRoot, absDir, relative: relative.split(path.sep).join("/") };
  }

  async readDir(root: string, dir: string, showIgnored = false): Promise<NodeReadDirResult> {
    const { absRoot, absDir, relative } = this.resolveDir(root, dir);
    const rules = await loadGitignoreRules(this.gitignoreCache, absRoot);

    let dirents;
    try {
      dirents = await fs.readdir(absDir, { withFileTypes: true });
    } catch (error) {
      mapNodeFsError(error);
    }

    const candidates: Array<{
      readonly name: string;
      readonly fullPath: string;
      readonly entryRel: string;
      readonly isDir: boolean;
      readonly ignored: boolean;
    }> = [];
    let truncated = false;

    for (const dirent of dirents) {
      const isDir = dirent.isDirectory();
      const isFile = dirent.isFile();
      if (!isDir && !isFile) continue;

      const entryRel = relative ? `${relative}/${dirent.name}` : dirent.name;
      const ignored = isIgnoredByRules(entryRel, isDir, rules);
      if (ignored && !showIgnored) continue;

      candidates.push({
        name: dirent.name,
        fullPath: path.join(absDir, dirent.name),
        entryRel,
        isDir,
        ignored,
      });

      if (candidates.length >= MAX_DIR_ENTRIES) {
        truncated = true;
        break;
      }
    }

    const stated = await Promise.all(
      candidates.map(async (item): Promise<NodeWorkspaceEntry | null> => {
        try {
          const stat = await fs.stat(item.fullPath);
          return {
            name: item.name,
            path: item.fullPath,
            relativePath: item.entryRel,
            type: item.isDir ? "directory" : "file",
            size: stat.size,
            mtimeMs: stat.mtimeMs,
            ignored: item.ignored || undefined,
          };
        } catch {
          return null;
        }
      }),
    );

    const entries = stated.filter((entry): entry is NodeWorkspaceEntry => entry !== null);
    entries.sort((a, b) => {
      if (a.type !== b.type) return a.type === "directory" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    return { entries, truncated };
  }

  async searchFiles(
    root: string,
    query: string,
    signal?: AbortSignal,
  ): Promise<NodeSearchFilesResult> {
    signal?.throwIfAborted();
    const { absRoot } = this.resolveDir(root, root);
    try {
      const rootStat = await fs.stat(absRoot);
      if (!rootStat.isDirectory()) {
        throw new NodeFsError({
          kind: "invalid-path",
          message: `Workspace root is not a directory: ${absRoot}`,
        });
      }
    } catch (error) {
      mapNodeFsError(error);
    }

    const rules = await loadGitignoreRules(this.gitignoreCache, absRoot);
    signal?.throwIfAborted();
    const search = query.trim().toLowerCase();
    const items: Array<{ readonly path: string; readonly relativePath: string }> = [];
    const queue: Array<{ readonly absDir: string; readonly relDir: string }> = [
      { absDir: absRoot, relDir: "" },
    ];

    while (queue.length > 0) {
      signal?.throwIfAborted();
      const current = queue.shift()!;
      let dirents;
      try {
        dirents = await fs.readdir(current.absDir, { withFileTypes: true });
      } catch {
        continue;
      }
      signal?.throwIfAborted();
      for (const entry of dirents) {
        if (signal?.aborted) signal.throwIfAborted();
        if (entry.isSymbolicLink()) continue;
        const relativePath = current.relDir ? `${current.relDir}/${entry.name}` : entry.name;
        const isDir = entry.isDirectory();
        if (isIgnoredByRules(relativePath, isDir, rules)) continue;
        const fullPath = path.join(current.absDir, entry.name);
        if (isDir) {
          queue.push({ absDir: fullPath, relDir: relativePath });
          continue;
        }
        if (!entry.isFile()) continue;
        if (search.length > 0) {
          const candidate = relativePath.toLowerCase();
          let cursor = 0;
          for (const ch of search) {
            const index = candidate.indexOf(ch, cursor);
            if (index < 0) {
              cursor = -1;
              break;
            }
            cursor = index + 1;
          }
          if (cursor < 0) continue;
        }
        if (items.length === MAX_SEARCH_RESULTS) {
          return { items, truncated: true };
        }
        items.push({ path: fullPath, relativePath });
      }
    }
    signal?.throwIfAborted();
    return { items, truncated: false };
  }
}

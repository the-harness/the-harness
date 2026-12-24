import { spawn } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type {
  FsGlobEntry,
  FsGlobOptions,
  FsGlobResult,
  FsGrepMatch,
  FsGrepOptions,
  FsGrepResult,
} from "@harness/fs";
import picomatch from "picomatch";
import { mapNodeFsError, NodeFsError } from "./errors.ts";

function runRg(
  args: readonly string[],
  cwd: string,
  signal?: AbortSignal,
): Promise<{ readonly stdout: string; readonly stderr: string; readonly exitCode: number }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn("rg", [...args], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    const onAbort = () => child.kill();
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout?.on("data", (d: Buffer) => outChunks.push(d));
    child.stderr?.on("data", (d: Buffer) => errChunks.push(d));
    child.on("error", (err) => {
      signal?.removeEventListener("abort", onAbort);
      reject(err);
    });
    child.on("close", (code) => {
      signal?.removeEventListener("abort", onAbort);
      if (signal?.aborted) {
        reject(new Error("Operation aborted"));
        return;
      }
      resolvePromise({
        stdout: Buffer.concat(outChunks).toString("utf-8"),
        stderr: Buffer.concat(errChunks).toString("utf-8"),
        exitCode: code ?? 1,
      });
    });
  });
}

function compileGlobMatcher(pattern: string): (relPath: string) => boolean {
  const glob = (sep === "\\" ? pattern.replaceAll("\\", "/") : pattern).replace(/^(?:\.\/)+/, "");
  return picomatch(glob, {
    dot: true,
    nocase: glob === glob.toLowerCase(),
    noext: true,
    nonegate: true,
    matchBase: !glob.includes("/"),
  });
}

export async function nodeGrep(
  nativePath: string,
  options: FsGrepOptions,
  signal?: AbortSignal,
): Promise<FsGrepResult<string>> {
  signal?.throwIfAborted();
  let st;
  try {
    st = await stat(nativePath);
  } catch (error) {
    mapNodeFsError(error);
  }
  signal?.throwIfAborted();

  const isDirectory = st.isDirectory();
  const cwd = isDirectory ? nativePath : dirname(nativePath);
  const target = isDirectory ? "." : nativePath;

  const args: string[] = ["--no-config", "--json", "--no-heading", "--color=never"];
  if (options.hidden) args.push("--hidden");
  if (options.includeIgnored) args.push("--no-ignore");
  if (options.ignoreCase) args.push("--ignore-case");
  if (options.literal) args.push("--fixed-strings");
  if (options.multiline) args.push("-U", "--multiline-dotall");
  if (options.glob) args.push("--glob", options.glob);
  if (options.type) args.push("--type", options.type);
  if (options.beforeContext !== undefined && options.beforeContext > 0) {
    args.push("-B", String(Math.trunc(options.beforeContext)));
  }
  if (options.afterContext !== undefined && options.afterContext > 0) {
    args.push("-A", String(Math.trunc(options.afterContext)));
  }
  args.push("--", options.pattern, target);

  const { stdout, stderr, exitCode } = await runRg(args, cwd, signal);
  if (exitCode !== 0 && exitCode !== 1) {
    throw new NodeFsError({
      kind: "io",
      message: stderr.trim() || `rg exited with code ${exitCode}`,
    });
  }

  const matches: FsGrepMatch<string>[] = [];
  let truncated = false;

  for (const rawLine of stdout.split("\n")) {
    if (!rawLine) continue;
    let parsed: {
      type?: string;
      data?: {
        path?: { text?: string };
        line_number?: number;
        lines?: { text?: string };
      };
    };
    try {
      parsed = JSON.parse(rawLine) as typeof parsed;
    } catch {
      continue;
    }
    if ((parsed.type !== "match" && parsed.type !== "context") || !parsed.data) continue;
    if (options.maxMatches !== undefined && matches.length >= options.maxMatches) {
      truncated = true;
      break;
    }
    const rawMatchedPath = parsed.data.path?.text ?? "";
    const absPath = isAbsolute(rawMatchedPath) ? resolve(rawMatchedPath) : resolve(cwd, rawMatchedPath);
    const relPath = isDirectory
      ? relative(nativePath, absPath).split(sep).join("/")
      : basename(absPath);
    const hasText = parsed.data.lines?.text !== undefined;
    matches.push({
      path: absPath,
      relativePath: relPath,
      lineNumber: parsed.data.line_number ?? 0,
      text: hasText ? parsed.data.lines!.text!.replace(/\r?\n$/, "") : "(line is not valid UTF-8)",
      ...(parsed.type === "context" ? { isContext: true } : {}),
      ...(!hasText ? { isBinary: true } : {}),
    });
  }

  return { matches, truncated };
}

export async function nodeGlob(
  nativePath: string,
  options: FsGlobOptions,
  signal?: AbortSignal,
): Promise<FsGlobResult<string>> {
  signal?.throwIfAborted();
  let st;
  try {
    st = await stat(nativePath);
  } catch (error) {
    mapNodeFsError(error);
  }
  if (!st.isDirectory()) {
    throw new NodeFsError({
      kind: "invalid-path",
      message: `Not a directory: ${nativePath}`,
    });
  }
  signal?.throwIfAborted();

  const matches = compileGlobMatcher(options.pattern);

  if (options.includeIgnored) {
    const entries: FsGlobEntry<string>[] = [];
    const hidden = options.hidden ?? true;
    const walk = async (dir: string): Promise<void> => {
      signal?.throwIfAborted();
      let dirEntries;
      try {
        dirEntries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of dirEntries) {
        if (!hidden && entry.name.startsWith(".")) continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full);
          continue;
        }
        if (!entry.isFile() && !entry.isSymbolicLink()) continue;
        const rel = relative(nativePath, full).split(sep).join("/");
        if (!matches(rel)) continue;
        let fileStat;
        try {
          fileStat = await stat(full);
        } catch {
          continue;
        }
        if (!fileStat.isFile()) continue;
        entries.push({ path: full, relativePath: rel, mtimeMs: fileStat.mtimeMs });
      }
    };
    await walk(nativePath);
    const truncated =
      options.maxResults !== undefined && entries.length > options.maxResults;
    return {
      entries: truncated ? entries.slice(0, options.maxResults) : entries,
      truncated,
    };
  }

  const args = ["--no-config", "--files", "--null"];
  if (options.hidden) args.push("--hidden");
  const { stdout, stderr, exitCode } = await runRg(args, nativePath, signal);
  if (exitCode !== 0 && exitCode !== 1) {
    throw new NodeFsError({
      kind: "io",
      message: stderr.trim() || `rg exited with code ${exitCode}`,
    });
  }

  const allPaths = stdout
    .split("\0")
    .filter(Boolean)
    .map((p) => p.split(sep).join("/"))
    .filter((p) => matches(p));

  const truncated =
    options.maxResults !== undefined && allPaths.length > options.maxResults;
  const selected = truncated ? allPaths.slice(0, options.maxResults) : allPaths;

  return {
    entries: selected.map((rel) => ({
      path: resolve(nativePath, rel),
      relativePath: rel,
    })),
    truncated,
  };
}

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

const MAX_STDERR_BYTES = 64 * 1024;

function isInsideGitDir(nativePath: string): boolean {
  return nativePath.split(sep).includes(".git");
}

function streamRg(
  args: readonly string[],
  cwd: string,
  delimiter: number,
  onRecord: (record: string) => boolean,
  signal?: AbortSignal,
): Promise<{ readonly stderr: string; readonly exitCode: number; readonly stoppedEarly: boolean }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn("rg", [...args], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let pending = Buffer.alloc(0);
    const errChunks: Buffer[] = [];
    let errBytes = 0;
    let stoppedEarly = false;

    const onAbort = () => child.kill();
    signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stoppedEarly) return;
      const buf = pending.length > 0 ? Buffer.concat([pending, chunk]) : chunk;
      let start = 0;
      while (true) {
        const idx = buf.indexOf(delimiter, start);
        if (idx === -1) break;
        if (idx > start) {
          const record = buf.subarray(start, idx).toString("utf-8");
          if (!onRecord(record)) {
            stoppedEarly = true;
            pending = Buffer.alloc(0);
            child.kill();
            return;
          }
        }
        start = idx + 1;
      }
      pending = start < buf.length ? Buffer.from(buf.subarray(start)) : Buffer.alloc(0);
    });

    child.stderr?.on("data", (d: Buffer) => {
      if (errBytes >= MAX_STDERR_BYTES) return;
      const slice =
        errBytes + d.length > MAX_STDERR_BYTES ? d.subarray(0, MAX_STDERR_BYTES - errBytes) : d;
      errChunks.push(slice);
      errBytes += slice.length;
    });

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
      if (!stoppedEarly && pending.length > 0) {
        if (!onRecord(pending.toString("utf-8"))) {
          stoppedEarly = true;
        }
      }
      resolvePromise({
        stderr: Buffer.concat(errChunks).toString("utf-8"),
        exitCode: code ?? 1,
        stoppedEarly,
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
  if (options.hidden) {
    args.push("--hidden");
    if (!isInsideGitDir(nativePath)) args.push("--glob", "!.git");
  }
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

  const matches: FsGrepMatch<string>[] = [];
  let truncated = false;

  const { stderr, exitCode, stoppedEarly } = await streamRg(
    args,
    cwd,
    0x0a,
    (rawLine) => {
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
        return true;
      }
      if ((parsed.type !== "match" && parsed.type !== "context") || !parsed.data) return true;
      if (options.maxMatches !== undefined && matches.length >= options.maxMatches) {
        truncated = true;
        return false;
      }
      const rawMatchedPath = parsed.data.path?.text ?? "";
      const absPath = isAbsolute(rawMatchedPath)
        ? resolve(rawMatchedPath)
        : resolve(cwd, rawMatchedPath);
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
      return true;
    },
    signal,
  );
  if (!stoppedEarly && exitCode !== 0 && exitCode !== 1) {
    throw new NodeFsError({
      kind: "io",
      message: stderr.trim() || `rg exited with code ${exitCode}`,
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
    let truncated = false;
    const walk = async (dir: string): Promise<void> => {
      if (truncated) return;
      signal?.throwIfAborted();
      let dirEntries;
      try {
        dirEntries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of dirEntries) {
        if (truncated) return;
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
        if (options.maxResults !== undefined && entries.length >= options.maxResults) {
          truncated = true;
          return;
        }
        entries.push({ path: full, relativePath: rel, mtimeMs: fileStat.mtimeMs });
      }
    };
    await walk(nativePath);
    return { entries, truncated };
  }

  const args = ["--no-config", "--files", "--null"];
  if (options.hidden) {
    args.push("--hidden");
    if (!isInsideGitDir(nativePath)) args.push("--glob", "!.git");
  }

  const selected: string[] = [];
  let truncated = false;
  const { stderr, exitCode, stoppedEarly } = await streamRg(
    args,
    nativePath,
    0x00,
    (record) => {
      const rel = sep === "/" ? record : record.split(sep).join("/");
      if (!matches(rel)) return true;
      if (options.maxResults !== undefined && selected.length >= options.maxResults) {
        truncated = true;
        return false;
      }
      selected.push(rel);
      return true;
    },
    signal,
  );
  if (!stoppedEarly && exitCode !== 0 && exitCode !== 1) {
    throw new NodeFsError({
      kind: "io",
      message: stderr.trim() || `rg exited with code ${exitCode}`,
    });
  }

  return {
    entries: selected.map((rel) => ({
      path: resolve(nativePath, rel),
      relativePath: rel,
    })),
    truncated,
  };
}

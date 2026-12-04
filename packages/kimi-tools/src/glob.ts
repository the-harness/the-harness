// Copyright (c) 2026 Moonshot AI. Portions adapted from Kimi Code under the MIT License (see ../LICENSE.kimi and ../../NOTICE).

import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, normalize, relative, resolve, sep } from "node:path";
import { CwdService } from "@harness/cwd";
import { inject } from "@harness/di";
import { TextBlock } from "@harness/llm";
import { ToolCallService } from "@harness/tool-call";
import { z } from "zod";
import { isSensitiveFile, useToolPathResolver } from "./path.ts";
import { kimiTool } from "./tool.ts";

/** `references/kimi-code` 中 Glob 的模型可见文本原文，仅做模板字面量转义。 */
const GLOB_DESCRIPTION = `Find files by glob pattern, sorted by modification time (most recent first).

Powered by ripgrep. Matches are files only — directories themselves are never listed; to find a directory, glob for a file inside it (e.g. \`**/fixtures/**\`).

Good patterns:
- \`*.ts\` — recursive from the search root; \`src/*.ts\` — only directly inside \`src/\`
- \`src/**/*.ts\` — recursive beneath \`src/\`
- \`*.{ts,tsx}\` and \`{src,test}/**/*.ts\` — brace expansion

Follow returned continuation offsets with unchanged search arguments. If results are partial, narrow the search and retry.

Avoid broad searches in dependency or build-output directories, especially with \`include_ignored\`; prefer a narrow \`path\` or \`pattern\`.
`;

const WINDOWS_PATH_HINT =
  "\n\nWindows note: the `path` argument accepts both Windows paths " +
  "(e.g. `C:\\Users\\foo`) and Git-Bash paths (e.g. `/c/...`). Matched paths are " +
  "returned in Windows backslash form; convert them to forward slashes before " +
  "using them in a Bash command.";

export const globParameters = z.object({
  pattern: z.string().describe("Glob pattern to match files."),
  head_limit: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(
      "Maximum number of matching paths to return after offset. Defaults to 100. Pass 0 to remove the match-count limit. The character limit still applies: large pages are saved for Read, and a continuation offset is provided when more paths remain. Search time and output capture limits still apply.",
    ),
  offset: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(
      "Number of matching paths to skip. Defaults to 0. Each call searches the current filesystem again; changes can shift results between pages.",
    ),
  path: z
    .string()
    .optional()
    .describe(
      "Directory to search. Accepts an absolute path, or a path relative to the current working directory. Defaults to the current working directory.",
    ),
  include_ignored: z
    .boolean()
    .optional()
    .describe(
      "Also match files excluded by ignore files such as `.gitignore`, `.ignore`, and `.rgignore` (for example `node_modules` or build outputs). Sensitive files (such as `.env`) remain filtered out for safety. VCS metadata directories (`.git` and similar) are always skipped, even when this is true. Defaults to false.",
    ),
  include_dirs: z
    .boolean()
    .optional()
    .describe(
      "Deprecated and ignored. Results are always files-only — directories are never listed. Accepted only so older calls that still pass this flag are not rejected by parameter validation.",
    ),
});

const DEFAULT_HEAD_LIMIT = 100;
const DEFAULT_TIMEOUT_MS = 20_000;
const SIGTERM_GRACE_MS = 5_000;
const MAX_OUTPUT_BYTES = 10 * 1024 * 1024;
const MAX_RETAINED_CHARS = 10_000_000;
const IS_WIN32 = process.platform === "win32";

const VCS_DIRECTORIES = [".git", ".svn", ".hg", ".bzr", ".jj", ".sl"] as const;
const SENSITIVE_KEY_BASENAMES = ["id_rsa", "id_ed25519", "id_ecdsa"] as const;
const SENSITIVE_DOT_VARIANT_SUFFIXES = [
  ".bak",
  ".backup",
  ".copy",
  ".disabled",
  ".key",
  ".old",
  ".orig",
  ".pem",
  ".save",
  ".tmp",
] as const;
const SENSITIVE_GLOBS = [
  "**/.env",
  ...SENSITIVE_KEY_BASENAMES.flatMap((name) => [
    `**/${name}`,
    `**/${name}[-_]*`,
    ...SENSITIVE_DOT_VARIANT_SUFFIXES.map((suffix) => `**/${name}${suffix}`),
  ]),
  "**/.aws/credentials",
  "**/.aws/credentials/**",
  "**/.gcp/credentials",
  "**/.gcp/credentials/**",
];

interface RunRgResult {
  readonly kind: "result";
  readonly exitCode: number;
  readonly stdoutText: string;
  readonly stderrText: string;
  readonly bufferTruncated: boolean;
  readonly stderrTruncated: boolean;
  readonly timedOut: boolean;
}

type RunRgOutcome = RunRgResult | { readonly kind: "aborted" };

export function useGlobTool(): void {
  const cwd = inject(CwdService).cwd;
  const resolvePath = useToolPathResolver();

  inject(ToolCallService).useTool(
    kimiTool({
      name: "Glob",
      description: IS_WIN32 ? GLOB_DESCRIPTION + WINDOWS_PATH_HINT : GLOB_DESCRIPTION,
      parameters: globParameters,
      async execute(args, ctx) {
        const workspaceDir = normalize(cwd);
        const searchRoot =
          args.path === undefined ? workspaceDir : normalize(resolvePath(args.path, "search"));

        const info = await stat(searchRoot).catch((error: unknown) => {
          if (isNotFound(error)) throw new Error(`${searchRoot} does not exist`);
          throw error;
        });
        if (!info.isDirectory()) throw new Error(`${searchRoot} is not a directory`);

        if (ctx.abortSignal.aborted) throw new Error("Glob aborted");

        const searchCwd = globSearchCwd(searchRoot);
        const runRg = async (singleThreaded: boolean): Promise<RunRgResult> => {
          let outcome: RunRgOutcome;
          try {
            outcome = await runRgOnce(
              buildRgArgs("rg", args, singleThreaded, searchRoot, searchCwd),
              ctx.abortSignal,
              searchCwd,
            );
          } catch (error) {
            throw new Error(formatSpawnError(error));
          }
          if (outcome.kind === "aborted") throw new Error("Glob aborted");
          return outcome;
        };

        let run = await runRg(false);
        if (shouldRetryRipgrepEagain(run)) run = await runRg(true);

        const { exitCode, stdoutText, stderrText, bufferTruncated, timedOut } = run;
        let traversalWarning: string | undefined;
        if (exitCode !== 0 && exitCode !== 1 && !timedOut && !bufferTruncated) {
          if (splitCompletePaths(stdoutText, true).length === 0) {
            throw new Error(formatGlobError(searchRoot, stderrText));
          }
          traversalWarning = formatGlobWarning(stderrText);
        }
        if (ctx.abortSignal.aborted) throw new Error("Glob aborted");

        const rawPaths = splitCompletePaths(stdoutText, bufferTruncated || timedOut).map((path) =>
          resolve(searchRoot, path),
        );
        const kept: string[] = [];
        let filteredSensitive = 0;
        for (const path of rawPaths) {
          if (isSensitiveFile(path)) filteredSensitive += 1;
          else kept.push(path);
        }

        const offset = args.offset ?? 0;
        const headLimit = args.head_limit ?? DEFAULT_HEAD_LIMIT;
        const limited =
          headLimit === 0 ? kept.slice(offset) : kept.slice(offset, offset + headLimit);
        const partial = bufferTruncated || timedOut || traversalWarning !== undefined;
        const shouldRelativize = isWithinDirectory(searchRoot, workspaceDir);
        const candidates = limited.map((path) =>
          shouldRelativize ? relativizeIfUnder(path, searchRoot) : path,
        );

        const warnings: string[] = [];
        if (timedOut) {
          warnings.push(
            `Glob timed out after ${String(DEFAULT_TIMEOUT_MS / 1000)}s; partial results returned.`,
          );
        }
        if (bufferTruncated) {
          warnings.push(
            `[stdout truncated at ${String(MAX_OUTPUT_BYTES)} bytes; results may be incomplete — use a more specific pattern]`,
          );
        }
        if (traversalWarning !== undefined) warnings.push(traversalWarning);

        const pageNotices = (count: number, characterLimited: boolean) => {
          const lines = [...warnings];
          const footer: string[] = [];
          const truncated = characterLimited || offset + count < kept.length;
          if (count === 0) {
            if (kept.length > 0) {
              const resultSet = partial ? "collected partial result set" : "current result set";
              lines.push(
                `No more matches at offset=${String(offset)} in the ${resultSet} (${String(kept.length)} matches).`,
              );
            } else if (partial) {
              lines.push("No matches collected; search incomplete.");
            } else if (filteredSensitive > 0) {
              lines.push(
                `No non-sensitive matches found (${String(filteredSensitive)} sensitive file(s) filtered).`,
              );
            } else {
              lines.push("No matches found");
            }
          } else if (truncated || offset > 0 || partial) {
            const total = partial
              ? `${String(kept.length)} collected matches (partial result set)`
              : String(kept.length);
            lines.push(
              `Showing matches ${String(offset + 1)}–${String(offset + count)} of ${total}.`,
            );
          }
          if (characterLimited) {
            lines.push("Character limit reached; only complete paths are returned.");
          }
          if (truncated) {
            lines.push(
              `Continue with the same search arguments and offset=${String(offset + count)}.`,
            );
            if (!characterLimited) {
              lines.push("To remove the match-count limit, omit offset and use head_limit=0.");
            }
          }
          if (filteredSensitive > 0 && (kept.length > 0 || partial)) {
            footer.push(`Filtered ${String(filteredSensitive)} sensitive file(s).`);
          }
          if (!truncated && !partial && offset === 0 && headLimit > 0 && count === headLimit) {
            footer.push(`Found ${String(count)} matches`);
          }
          return { lines, footer };
        };

        const noticeChars = Math.max(
          ...[false, true].map((characterLimited) => {
            const { lines, footer } = pageNotices(candidates.length, characterLimited);
            return [...lines, ...footer].join("\n").length + 2;
          }),
        );
        let remaining = MAX_RETAINED_CHARS - noticeChars;
        const displayLines: string[] = [];
        for (const path of candidates) {
          if (path.length + 1 > remaining) break;
          displayLines.push(path);
          remaining -= path.length + 1;
        }
        if (candidates.length > 0 && displayLines.length === 0) {
          throw new Error(
            "Glob cannot fit a complete path and its diagnostics within the output limit. Narrow the search path or pattern.",
          );
        }

        const notices = pageNotices(
          displayLines.length,
          displayLines.length < candidates.length,
        );
        const text = [...notices.lines, ...displayLines, ...notices.footer].join("\n");
        return [TextBlock.create({ text })];
      },
    }),
  );
}

function comparablePath(path: string): string {
  return IS_WIN32 ? path.toLowerCase() : path;
}

function isWithinDirectory(candidate: string, base: string): boolean {
  const normCandidate = comparablePath(normalize(candidate));
  const normBase = comparablePath(normalize(base));
  if (normCandidate === normBase) return true;
  const prefix = normBase.endsWith(sep) ? normBase : normBase + sep;
  return normCandidate.startsWith(prefix);
}

function relativizeIfUnder(candidate: string, base: string): string {
  const normCandidate = normalize(candidate);
  const normBase = normalize(base);
  const comparableCandidate = comparablePath(normCandidate);
  const comparableBase = comparablePath(normBase);
  if (comparableCandidate === comparableBase) return ".";
  const prefix = comparableBase.endsWith(sep) ? comparableBase : comparableBase + sep;
  if (comparableCandidate.startsWith(prefix)) return normCandidate.slice(prefix.length);
  return normCandidate;
}

function globSearchCwd(searchRoot: string): string {
  let cwd = searchRoot;
  while (IS_WIN32 && cwd.length >= 260) {
    const parent = dirname(cwd);
    if (parent === cwd) break;
    cwd = parent;
  }
  return cwd;
}

function buildRgArgs(
  rgPath: string,
  args: z.infer<typeof globParameters>,
  singleThreaded: boolean,
  searchRoot: string,
  cwd: string,
): string[] {
  const prefix = relative(cwd, searchRoot).replaceAll("\\", "/").replace(/[\\*?[\]{}!]/g, "\\$&");
  const searchGlob = (pattern: string): string => {
    if (cwd === searchRoot) return pattern;
    const negative = pattern.startsWith("!");
    const body = negative ? pattern.slice(1) : pattern;
    if (body.length === 0) return pattern;
    const anchored = body.startsWith("/") || body.replace(/\/$/, "").includes("/");
    return `${negative ? "!" : ""}${prefix}/${anchored ? body.replace(/^\//, "") : `**/${body}`}`;
  };
  const cmd: string[] = [rgPath];
  if (singleThreaded) cmd.push("-j", "1");
  cmd.push("--files", "--hidden", "--sortr=modified");
  for (const dir of VCS_DIRECTORIES) cmd.push("--glob", searchGlob(`!${dir}`));
  cmd.push("--glob", searchGlob(args.pattern));
  for (const glob of SENSITIVE_GLOBS) cmd.push("--glob", searchGlob(`!${glob}`));
  if (args.include_ignored) cmd.push("--no-ignore");
  cmd.push(cwd === searchRoot ? "." : searchRoot);
  return cmd;
}

function splitCompletePaths(stdoutText: string, truncatedOutput: boolean): string[] {
  let text = stdoutText;
  if (truncatedOutput && !text.endsWith("\n")) {
    const lastNewline = text.lastIndexOf("\n");
    text = lastNewline >= 0 ? text.slice(0, lastNewline + 1) : "";
  }
  return text.split("\n").filter((path) => path.length > 0);
}

function formatGlobError(searchRoot: string, stderr: string): string {
  const trimmed = stderr.trim();
  if (/no such file or directory/i.test(trimmed)) return `${searchRoot} does not exist`;
  return trimmed.length > 0 ? `Glob failed: ${trimmed}` : "Glob failed";
}

function formatGlobWarning(stderr: string): string {
  const trimmed = stderr.trim();
  return trimmed.length > 0
    ? `Glob completed with warnings; some directories could not be read: ${trimmed}`
    : "Glob completed with warnings; some directories could not be read.";
}

function formatSpawnError(error: unknown): string {
  if (isNotFound(error)) return rgUnavailableMessage(error);
  return error instanceof Error ? error.message : String(error);
}

function rgUnavailableMessage(cause: unknown): string {
  const detail =
    cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "unknown error";
  const binary = IS_WIN32 ? "rg.exe" : "rg";
  return (
    "ripgrep (rg) is not available and the automatic bootstrap failed.\n" +
    "\n" +
    `Error: ${detail}\n` +
    "\n" +
    "Fix options:\n" +
    "  macOS:   brew install ripgrep\n" +
    "  Ubuntu:  sudo apt-get install ripgrep\n" +
    "  Other:   https://github.com/BurntSushi/ripgrep#installation\n" +
    "\n" +
    `Alternatively, drop a static rg binary at ${join(homedir(), ".kimi-code", "bin", binary)}`
  );
}

function isNotFound(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null | undefined)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

function runRgOnce(
  rgArgs: readonly string[],
  signal: AbortSignal,
  cwd: string | undefined,
): Promise<RunRgOutcome> {
  const [command, ...args] = rgArgs;
  if (command === undefined) return Promise.reject(new Error("rg arguments are empty"));
  if (signal.aborted) return Promise.resolve({ kind: "aborted" });

  return new Promise<RunRgOutcome>((resolvePromise, rejectPromise) => {
    const child = spawn(command, args, { cwd, windowsHide: true });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let bufferTruncated = false;
    let stderrTruncated = false;
    let timedOut = false;
    let aborted = false;
    let killing = false;
    let settled = false;
    let killTimer: NodeJS.Timeout | undefined;

    const killChild = (): void => {
      if (killing) return;
      killing = true;
      child.kill("SIGTERM");
      killTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }, SIGTERM_GRACE_MS);
      killTimer.unref();
    };
    const onAbort = (): void => {
      aborted = true;
      killChild();
    };
    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      killChild();
    }, DEFAULT_TIMEOUT_MS);
    const cleanup = (): void => {
      clearTimeout(timeoutTimer);
      if (killTimer !== undefined) clearTimeout(killTimer);
      signal.removeEventListener("abort", onAbort);
    };

    child.stdout.on("data", (chunk: Buffer) => {
      if (bufferTruncated) return;
      if (stdoutBytes + chunk.length > MAX_OUTPUT_BYTES) {
        const remaining = MAX_OUTPUT_BYTES - stdoutBytes;
        if (remaining > 0) stdout.push(chunk.subarray(0, remaining));
        stdoutBytes = MAX_OUTPUT_BYTES;
        bufferTruncated = true;
        killChild();
        return;
      }
      stdout.push(chunk);
      stdoutBytes += chunk.length;
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderrTruncated) return;
      if (stderrBytes + chunk.length > MAX_OUTPUT_BYTES) {
        const remaining = MAX_OUTPUT_BYTES - stderrBytes;
        if (remaining > 0) stderr.push(chunk.subarray(0, remaining));
        stderrBytes = MAX_OUTPUT_BYTES;
        stderrTruncated = true;
        return;
      }
      stderr.push(chunk);
      stderrBytes += chunk.length;
    });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectPromise(error);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (aborted) {
        resolvePromise({ kind: "aborted" });
        return;
      }
      resolvePromise({
        kind: "result",
        exitCode: code ?? 0,
        stdoutText: Buffer.concat(stdout).toString("utf8"),
        stderrText: Buffer.concat(stderr).toString("utf8"),
        bufferTruncated,
        stderrTruncated,
        timedOut,
      });
    });

    try {
      child.stdin.end();
    } catch {
    }
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
}

function shouldRetryRipgrepEagain(result: RunRgResult): boolean {
  return (
    result.exitCode !== 0 &&
    result.exitCode !== 1 &&
    !result.timedOut &&
    !result.bufferTruncated &&
    (result.stderrText.includes("os error 11") ||
      result.stderrText.includes("Resource temporarily unavailable"))
  );
}

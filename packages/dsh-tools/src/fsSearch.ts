import { spawn } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { CwdService } from "@harness/cwd";
import { inject, optionalInject } from "@harness/di";
import { TextBlock } from "@harness/llm";
import { ToolCallService } from "@harness/tool-call";
import { z } from "zod";
import { DshSpillService } from "@harness/dsh-spill";
import { dshTool } from "@harness/dsh-tool";

const GLOB_MAX_RESULTS = 100;
const GREP_MAX_MATCHES = 250;
const GREP_MAX_LINE_BYTES = 2000;

export const globParameters = z.object({
  pattern: z
    .string()
    .describe(
      'Glob pattern to match file paths against (e.g. "**/*.ts", "src/**/*.test.js"). A pattern with no "/" matches the basename at any depth, so "*" and "*.ts" both search the whole tree; include a separator to anchor the depth.',
    ),
  path: z
    .string()
    .optional()
    .describe(
      "Directory to search in. Defaults to the session workspace; a relative path resolves against it.",
    ),
});

export const grepParameters = z.object({
  pattern: z.string().describe("Regular expression to search for (ripgrep syntax)."),
  path: z
    .string()
    .optional()
    .describe(
      "File or directory to search. Defaults to the session workspace; a relative path resolves against it.",
    ),
  include: z
    .string()
    .optional()
    .describe(
      'One glob filter for which files to search (e.g. "*.ts", "*.{js,jsx}"). Not a list; negation is not supported.',
    ),
});

export function useFsSearchTools(): void {
  const toolCall = inject(ToolCallService);
  const cwdService = inject(CwdService);
  const spill = optionalInject(DshSpillService);

  toolCall.useTool(
    dshTool({
      name: "glob",
      description: `Find files, not directories, whose paths match a glob pattern, including hidden and ignored files. Returns up to ${GLOB_MAX_RESULTS} paths in modification-time order; a larger result keeps the first paths and reports where the complete list was saved.`,
      parameters: globParameters,
      skipSpill: true,
      async execute(args) {
        const root = args.path ? resolve(cwdService.cwd, args.path) : cwdService.cwd;
        const matcher = compileGlob(args.pattern);
        const matches: { path: string; mtimeMs: number }[] = [];
        await walkFiles(root, root, matcher, matches);
        matches.sort((a, b) => b.mtimeMs - a.mtimeMs);

        if (matches.length === 0) {
          return [TextBlock.create({ text: "No files found" })];
        }

        const allPaths = matches.map((m) => m.path);
        if (allPaths.length <= GLOB_MAX_RESULTS) {
          return [TextBlock.create({ text: allPaths.join("\n") })];
        }

        const shown = allPaths.slice(0, GLOB_MAX_RESULTS);
        const ref = spill?.saveText("glob.txt", allPaths.join("\n"));
        const recovery = ref
          ? `Full sorted result stored at: ${ref.locator}. ${ref.retrievalHint}`
          : "The complete result could not be saved; narrow pattern or path to see more.";
        return [
          TextBlock.create({
            text: `${shown.join("\n")}\n\n(Showing ${shown.length} of ${allPaths.length} paths. ${recovery})`,
          }),
        ];
      },
    }),
  );

  toolCall.useTool(
    dshTool({
      name: "grep",
      description: `Search file contents with a ripgrep regular expression. Returns matching lines with line numbers, grouped by file. Returns up to ${GREP_MAX_MATCHES} matches; a larger result reports where the complete match list was saved.`,
      parameters: grepParameters,
      skipSpill: true,
      async execute(args, { abortSignal: signal }) {
        const target = args.path ? resolve(cwdService.cwd, args.path) : cwdService.cwd;
        const rgArgs = ["--json", "--no-heading", "--color=never"];
        if (args.include) {
          rgArgs.push("--glob", args.include);
        }
        rgArgs.push("--", args.pattern, target);

        const stdout = await runRg(rgArgs, cwdService.cwd, signal);
        const matches: { path: string; lineNumber: number; line: string }[] = [];

        for (const rawLine of stdout.split("\n")) {
          if (!rawLine) continue;
          let parsed: {
            type?: string;
            data?: {
              path?: { text?: string };
              line_number?: number;
              lines?: { text?: string; bytes?: string };
            };
          };
          try {
            parsed = JSON.parse(rawLine) as typeof parsed;
          } catch {
            continue;
          }
          if (parsed.type !== "match" || !parsed.data) continue;
          const rawPath = parsed.data.path?.text ?? "";
          const rel = relative(cwdService.cwd, resolve(cwdService.cwd, rawPath));
          const displayPath = rel && !rel.startsWith("..") ? rel : rawPath;
          const lineNumber = parsed.data.line_number ?? 0;
          const text =
            parsed.data.lines?.text !== undefined
              ? truncateLineBytes(parsed.data.lines.text.replace(/\r?\n$/, ""), GREP_MAX_LINE_BYTES)
              : "(line is not valid UTF-8)";
          matches.push({ path: displayPath, lineNumber, line: text });
        }

        if (matches.length === 0) {
          return [TextBlock.create({ text: "No matches found" })];
        }

        const truncated = matches.length > GREP_MAX_MATCHES;
        const kept = truncated ? matches.slice(0, GREP_MAX_MATCHES) : matches;
        const header = truncated
          ? `Found ${kept.length} of ${matches.length} matches`
          : `Found ${matches.length} ${matches.length === 1 ? "match" : "matches"}`;
        const body = formatGrepMatches(kept);

        if (!truncated) {
          return [TextBlock.create({ text: `${header}\n\n${body}` })];
        }

        const fullBody = formatGrepMatches(matches);
        const ref = spill?.saveText("grep.txt", `Found ${matches.length} matches\n\n${fullBody}`);
        const recovery = ref
          ? `Full grep result stored at: ${ref.locator}. ${ref.retrievalHint}`
          : "The complete result could not be saved; narrow pattern, path, or include to see more.";
        return [TextBlock.create({ text: `${header}\n\n${body}\n\n(${recovery})` })];
      },
    }),
  );
}

function formatGrepMatches(
  matches: readonly { path: string; lineNumber: number; line: string }[],
): string {
  const groups = new Map<string, { lineNumber: number; line: string }[]>();
  for (const m of matches) {
    let list = groups.get(m.path);
    if (!list) {
      list = [];
      groups.set(m.path, list);
    }
    list.push({ lineNumber: m.lineNumber, line: m.line });
  }
  const sections: string[] = [];
  for (const [path, list] of groups) {
    sections.push(`${path}\n${list.map((m) => `Line ${m.lineNumber}: ${m.line}`).join("\n")}`);
  }
  return sections.join("\n\n");
}

function truncateLineBytes(line: string, maxBytes: number): string {
  const buf = Buffer.from(line, "utf8");
  if (buf.length <= maxBytes) return line;
  let end = maxBytes;
  while (end > 0 && (buf.readUInt8(end) & 0xc0) === 0x80) end -= 1;
  return `${buf.subarray(0, end).toString("utf8")}...`;
}

async function runRg(args: readonly string[], cwd: string, signal: AbortSignal): Promise<string> {
  return new Promise((resolveOut, rejectOut) => {
    const child = spawn("rg", args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const onAbort = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
    };
    signal.addEventListener("abort", onAbort, { once: true });
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      signal.removeEventListener("abort", onAbort);
      rejectOut(err);
    });
    child.on("close", (code) => {
      signal.removeEventListener("abort", onAbort);
      // rg exits 1 when no matches found
      if (code === 0 || code === 1) {
        resolveOut(stdout);
      } else {
        rejectOut(new Error(stderr.trim() || `rg exited with code ${code}`));
      }
    });
  });
}

async function walkFiles(
  root: string,
  dir: string,
  matcher: RegExp,
  out: { path: string; mtimeMs: number }[],
): Promise<void> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name === ".git") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      await walkFiles(root, full, matcher, out);
    } else if (entry.isFile()) {
      const rel = relative(root, full).replaceAll("\\", "/");
      if (matcher.test(rel)) {
        try {
          const s = await stat(full);
          out.push({ path: rel, mtimeMs: s.mtimeMs });
        } catch {
          // ignore
        }
      }
    }
  }
}

function compileGlob(pattern: string): RegExp {
  const normalized = pattern.replaceAll("\\", "/");
  const hasSlash = normalized.includes("/");
  const source = hasSlash ? normalized : `**/${normalized}`;
  let regex = "^";
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    if (ch === "*") {
      if (source[i + 1] === "*") {
        if (source[i + 2] === "/") {
          regex += "(?:.+/)?";
          i += 3;
          continue;
        }
        regex += ".*";
        i += 2;
        continue;
      }
      regex += "[^/]*";
      i += 1;
    } else if (ch === "?") {
      regex += "[^/]";
      i += 1;
    } else if (ch === "{") {
      const close = source.indexOf("}", i);
      if (close !== -1) {
        const parts = source
          .slice(i + 1, close)
          .split(",")
          .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        regex += `(?:${parts.join("|")})`;
        i = close + 1;
        continue;
      }
      regex += "\\{";
      i += 1;
    } else {
      regex += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      i += 1;
    }
  }
  regex += "$";
  return new RegExp(regex);
}

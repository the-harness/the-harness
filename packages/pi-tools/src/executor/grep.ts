// Copyright (c) 2025 Mario Zechner. Portions adapted from pi under the MIT License (see ../LICENSE.pi and ../../NOTICE).

import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { TextBlock } from "@harness/llm";
import { resolvePiPath } from "../path.ts";
import {
  DEFAULT_MAX_BYTES,
  GREP_DEFAULT_LIMIT,
  GREP_MAX_LINE_LENGTH,
  formatSize,
  truncateHead,
} from "../truncate.ts";

export interface ExecuteGrepInput {
  readonly pattern: string;
  readonly path?: string;
  readonly glob?: string;
  readonly ignoreCase?: boolean;
  readonly literal?: boolean;
  readonly context?: number;
  readonly limit?: number;
}

export async function executeGrep(
  cwd: string | { readonly cwd: string; resolve(path: string): string },
  { pattern, path, glob, ignoreCase, literal, context, limit }: ExecuteGrepInput,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const searchPath = resolvePiPath(path ?? ".", cwd);
  const isDirectory = (await stat(searchPath)).isDirectory();
  signal?.throwIfAborted();
  const effectiveLimit = limit ?? GREP_DEFAULT_LIMIT;
  const baseCwd = typeof cwd === "string" ? cwd : cwd.cwd;

  const args = ["--no-config", "--hidden", "--line-number", "--no-heading", "--color=never"];
  if (ignoreCase) args.push("--ignore-case");
  if (literal) args.push("--fixed-strings");
  if (glob) args.push("--glob", glob);
  if (context && context > 0) args.push("--context", String(Math.trunc(context)));
  args.push("--", pattern, isDirectory ? "." : searchPath);

  const stdout = await new Promise<string>((resolve, reject) => {
    const child = spawn("rg", args, {
      cwd: isDirectory ? searchPath : baseCwd,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const chunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    const onAbort = () => child.kill();
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout?.on("data", (d: Buffer) => chunks.push(d));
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
      if (code !== 0 && code !== 1) {
        reject(
          new Error(
            Buffer.concat(errChunks).toString("utf-8").trim() || `rg exited with code ${code}`,
          ),
        );
        return;
      }
      resolve(Buffer.concat(chunks).toString("utf-8"));
    });
  });

  const rawLines = stdout.split(/\r?\n/).filter((line) => line.length > 0);
  if (rawLines.length === 0) {
    return [TextBlock.create({ text: "No matches found" })];
  }

  const limitReached = rawLines.length > effectiveLimit;
  const selected = limitReached ? rawLines.slice(0, effectiveLimit) : rawLines;
  let linesTruncated = false;
  const formatted = selected.map((line) => {
    if (line.length > GREP_MAX_LINE_LENGTH) {
      linesTruncated = true;
      return `${line.slice(0, GREP_MAX_LINE_LENGTH)}... [truncated]`;
    }
    return line;
  });

  const truncation = truncateHead(formatted.join("\n"), {
    maxLines: Number.MAX_SAFE_INTEGER,
  });
  let output = truncation.content;
  const notices: string[] = [];
  if (limitReached) {
    notices.push(
      `${effectiveLimit} matches limit reached. Use limit=${effectiveLimit * 2} for more, or refine pattern`,
    );
  }
  if (truncation.truncated) {
    notices.push(`${formatSize(DEFAULT_MAX_BYTES)} limit reached`);
  }
  if (linesTruncated) {
    notices.push(
      `Some lines truncated to ${GREP_MAX_LINE_LENGTH} chars. Use read tool to see full lines`,
    );
  }
  if (notices.length > 0) {
    output += `\n\n[${notices.join(". ")}]`;
  }
  return [TextBlock.create({ text: output })];
}

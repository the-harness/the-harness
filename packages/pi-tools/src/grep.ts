// Copyright (c) 2025 Mario Zechner. Portions adapted from pi under the MIT License (see ../LICENSE.pi and ../../NOTICE).

import type { FsService, OsFsPath } from "@harness/fs";
import { TextBlock } from "@harness/llm";
import { resolvePiOsPath } from "./path.ts";
import {
  DEFAULT_MAX_BYTES,
  GREP_DEFAULT_LIMIT,
  GREP_MAX_LINE_LENGTH,
  formatSize,
  truncateHead,
} from "./truncate.ts";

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
  fs: FsService,
  cwd: OsFsPath,
  { pattern, path, glob, ignoreCase, literal, context, limit }: ExecuteGrepInput,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const searchPath = resolvePiOsPath(path ?? ".", cwd);
  const effectiveLimit = limit ?? GREP_DEFAULT_LIMIT;
  const ctxLines = context && context > 0 ? Math.trunc(context) : undefined;

  const result = await fs.grep(
    searchPath,
    {
      pattern,
      hidden: true,
      ...(glob !== undefined ? { glob } : {}),
      ...(ignoreCase !== undefined ? { ignoreCase } : {}),
      ...(literal !== undefined ? { literal } : {}),
      ...(ctxLines !== undefined ? { beforeContext: ctxLines, afterContext: ctxLines } : {}),
      maxMatches: effectiveLimit,
    },
    signal,
  );

  if (result.matches.length === 0) {
    return [TextBlock.create({ text: "No matches found" })];
  }

  let linesTruncated = false;
  const formatted = result.matches.map((m) => {
    const sepChar = m.isContext ? "-" : ":";
    const line = `${m.relativePath}${sepChar}${m.lineNumber}${sepChar}${m.text}`;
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
  if (result.truncated) {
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

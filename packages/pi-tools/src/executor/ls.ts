// Copyright (c) 2025 Mario Zechner. Portions adapted from pi under the MIT License (see ../LICENSE.pi and ../../NOTICE).

import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { TextBlock } from "@harness/llm";
import { resolvePiPath, type PiPathResolver } from "../path.ts";
import { DEFAULT_MAX_BYTES, LS_DEFAULT_LIMIT, formatSize, truncateHead } from "../truncate.ts";

export interface ExecuteLsInput {
  readonly path?: string;
  readonly limit?: number;
}

export async function executeLs(
  cwd: PiPathResolver,
  { path, limit }: ExecuteLsInput,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const dirPath = resolvePiPath(path ?? ".", cwd);
  const dirStat = await stat(dirPath);
  signal?.throwIfAborted();
  if (!dirStat.isDirectory()) {
    throw new Error(`Not a directory: ${dirPath}`);
  }

  const entries = await readdir(dirPath);
  signal?.throwIfAborted();
  entries.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));

  const effectiveLimit = limit ?? LS_DEFAULT_LIMIT;
  const results: string[] = [];
  let entryLimitReached = false;

  for (const entry of entries) {
    if (results.length >= effectiveLimit) {
      entryLimitReached = true;
      break;
    }
    const entryStat = await stat(join(dirPath, entry)).catch(() => undefined);
    signal?.throwIfAborted();
    if (entryStat !== undefined) {
      results.push(entryStat.isDirectory() ? `${entry}/` : entry);
    }
  }

  if (results.length === 0) {
    return [TextBlock.create({ text: "(empty directory)" })];
  }

  const truncation = truncateHead(results.join("\n"), {
    maxLines: Number.MAX_SAFE_INTEGER,
  });
  let output = truncation.content;
  const notices: string[] = [];
  if (entryLimitReached) {
    notices.push(
      `${effectiveLimit} entries limit reached. Use limit=${effectiveLimit * 2} for more`,
    );
  }
  if (truncation.truncated) {
    notices.push(`${formatSize(DEFAULT_MAX_BYTES)} limit reached`);
  }
  if (notices.length > 0) {
    output += `\n\n[${notices.join(". ")}]`;
  }
  return [TextBlock.create({ text: output })];
}

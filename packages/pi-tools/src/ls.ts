// Copyright (c) 2025 Mario Zechner. Portions adapted from pi under the MIT License (see ../LICENSE.pi and ../../NOTICE).

import type { FsService, OsFsPath } from "@harness/fs";
import { TextBlock } from "@harness/llm";
import { resolvePiOsPath } from "./path.ts";
import { DEFAULT_MAX_BYTES, LS_DEFAULT_LIMIT, formatSize, truncateHead } from "./truncate.ts";

export interface ExecuteLsInput {
  readonly path?: string;
  readonly limit?: number;
}

export async function executeLs(
  fs: FsService,
  cwd: OsFsPath,
  { path, limit }: ExecuteLsInput,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const dirPath = resolvePiOsPath(path ?? ".", cwd);
  const dirStat = await fs.stat(dirPath, signal);
  signal?.throwIfAborted();
  if (dirStat.type !== "directory") {
    throw new Error(`Not a directory: ${dirPath.display}`);
  }

  const { entries } = await fs.readDir(dirPath, undefined, signal);
  signal?.throwIfAborted();
  const sorted = [...entries].sort((a, b) =>
    a.name.toLowerCase().localeCompare(b.name.toLowerCase()),
  );

  const effectiveLimit = limit ?? LS_DEFAULT_LIMIT;
  const results: string[] = [];
  let entryLimitReached = false;

  for (const entry of sorted) {
    if (results.length >= effectiveLimit) {
      entryLimitReached = true;
      break;
    }
    let entryType = entry.type;
    if (entryType === "symlink") {
      const targetStat = await fs.stat(entry.path, signal).catch(() => undefined);
      signal?.throwIfAborted();
      if (!targetStat) continue;
      entryType = targetStat.type;
    }
    results.push(entryType === "directory" ? `${entry.name}/` : entry.name);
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

// Copyright (c) 2025 Mario Zechner. Portions adapted from pi under the MIT License (see ../LICENSE.pi and ../../NOTICE).

import type { FsService, OsFsPath } from "@harness/fs";
import { TextBlock } from "@harness/llm";
import { resolvePiOsPath } from "./path.ts";
import { DEFAULT_MAX_BYTES, FIND_DEFAULT_LIMIT, formatSize, truncateHead } from "./truncate.ts";

export interface ExecuteFindInput {
  readonly pattern: string;
  readonly path?: string;
  readonly limit?: number;
}

export async function executeFind(
  fs: FsService,
  cwd: OsFsPath,
  { pattern, path, limit }: ExecuteFindInput,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const searchDir = resolvePiOsPath(path ?? ".", cwd);
  const effectiveLimit = limit ?? FIND_DEFAULT_LIMIT;

  const result = await fs.glob(
    searchDir,
    {
      pattern,
      hidden: true,
      maxResults: effectiveLimit,
    },
    signal,
  );

  if (result.entries.length === 0) {
    return [TextBlock.create({ text: "No files found matching pattern" })];
  }

  const truncation = truncateHead(result.entries.map((e) => e.relativePath).join("\n"), {
    maxLines: Number.MAX_SAFE_INTEGER,
  });
  let output = truncation.content;
  const notices: string[] = [];
  if (result.truncated) {
    notices.push(
      `${effectiveLimit} results limit reached. Use limit=${effectiveLimit * 2} for more, or refine pattern`,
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

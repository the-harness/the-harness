// Copyright (c) 2025 Mario Zechner. Portions adapted from pi under the MIT License (see ../LICENSE.pi and ../../NOTICE).

import type { FsService, OsFsPath } from "@harness/fs";
import { TextBlock } from "@harness/llm";
import { resolvePiOsPath } from "./path.ts";

export async function executeWrite(
  fs: FsService,
  cwd: OsFsPath,
  input: { readonly path: string; readonly content: string },
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const targetPath = resolvePiOsPath(input.path, cwd);
  await fs.write(targetPath, Buffer.from(input.content, "utf-8"), { create: true, overwrite: true }, signal);
  signal?.throwIfAborted();
  return [TextBlock.create({ text: `Successfully wrote to ${input.path}` })];
}

// Copyright (c) 2025 Mario Zechner. Portions adapted from pi under the MIT License (see ../LICENSE.pi and ../../NOTICE).

import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { TextBlock } from "@harness/llm";
import { resolvePiPath, type PiPathResolver } from "../path.ts";

export async function executeWrite(
  cwd: PiPathResolver,
  input: { readonly path: string; readonly content: string },
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const absolutePath = resolvePiPath(input.path, cwd);
  await mkdir(dirname(absolutePath), { recursive: true });
  signal?.throwIfAborted();
  await writeFile(absolutePath, input.content, "utf-8");
  signal?.throwIfAborted();
  return [TextBlock.create({ text: `Successfully wrote to ${input.path}` })];
}

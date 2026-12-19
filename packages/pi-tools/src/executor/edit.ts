// Copyright (c) 2025 Mario Zechner. Portions adapted from pi under the MIT License (see ../LICENSE.pi and ../../NOTICE).

import { constants } from "node:fs";
import { access, readFile, writeFile } from "node:fs/promises";
import { TextBlock } from "@harness/llm";
import { resolvePiPath, type PiPathResolver } from "../path.ts";

function normalizeToLF(text: string): string {
  return text.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
}

function applyEdits(
  normalizedContent: string,
  edits: ReadonlyArray<{ readonly oldText: string; readonly newText: string }>,
  path: string,
): string {
  const matched = edits.map((edit, editIndex) => {
    const oldText = normalizeToLF(edit.oldText);
    const newText = normalizeToLF(edit.newText);
    const matchIndex = normalizedContent.indexOf(oldText);
    if (matchIndex === -1) {
      throw new Error(`Could not find edits[${editIndex}] in ${path}.`);
    }
    const occurrences = normalizedContent.split(oldText).length - 1;
    if (occurrences > 1) {
      throw new Error(`Found ${occurrences} occurrences of edits[${editIndex}] in ${path}.`);
    }
    return { editIndex, matchIndex, matchLength: oldText.length, newText };
  });

  matched.sort((a, b) => a.matchIndex - b.matchIndex);
  for (let i = 1; i < matched.length; i++) {
    const prev = matched[i - 1]!;
    const curr = matched[i]!;
    if (prev.matchIndex + prev.matchLength > curr.matchIndex) {
      throw new Error(`edits[${prev.editIndex}] and edits[${curr.editIndex}] overlap in ${path}.`);
    }
  }

  let updated = normalizedContent;
  for (let i = matched.length - 1; i >= 0; i--) {
    const item = matched[i]!;
    updated =
      updated.slice(0, item.matchIndex) +
      item.newText +
      updated.slice(item.matchIndex + item.matchLength);
  }

  if (updated === normalizedContent) {
    throw new Error(`No changes made to ${path}.`);
  }
  return updated;
}

export async function executeEdit(
  cwd: PiPathResolver,
  input: {
    readonly path: string;
    readonly edits: ReadonlyArray<{ readonly oldText: string; readonly newText: string }>;
  },
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const absolutePath = resolvePiPath(input.path, cwd);
      await access(absolutePath, constants.R_OK | constants.W_OK);
      signal?.throwIfAborted();

      const raw = await readFile(absolutePath, "utf-8");
      signal?.throwIfAborted();

      const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
      const text = bom ? raw.slice(1) : raw;
      const crlf = text.includes("\r\n");
      const updated = applyEdits(normalizeToLF(text), input.edits, input.path);
      await writeFile(
        absolutePath,
        bom + (crlf ? updated.replaceAll("\n", "\r\n") : updated),
        "utf-8",
      );
      signal?.throwIfAborted();

  return [TextBlock.create({ text: `Successfully replaced ${input.edits.length} block(s) in ${input.path}.` })];
}

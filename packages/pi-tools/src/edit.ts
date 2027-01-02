// Copyright (c) 2025 Mario Zechner. Portions adapted from pi under the MIT License (see ../LICENSE.pi and ../../NOTICE).

import type { FsService, OsFsPath } from "@harness/fs";
import { TextBlock } from "@harness/llm";
import { resolvePiOsPath } from "./path.ts";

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
  fs: FsService,
  cwd: OsFsPath,
  input: {
    readonly path: string;
    readonly edits: ReadonlyArray<{ readonly oldText: string; readonly newText: string }>;
  },
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const targetPath = resolvePiOsPath(input.path, cwd);
  const info = await fs.stat(targetPath, signal);
  if (info.writable === false) {
    throw new Error(`File is not writable: ${input.path}`);
  }
  signal?.throwIfAborted();

  const { bytes, version } = await fs.read(targetPath, undefined, signal);
  signal?.throwIfAborted();

  const raw = Buffer.from(bytes).toString("utf-8");
  const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
  const text = bom ? raw.slice(1) : raw;
  const crlf = text.includes("\r\n");
  const updated = applyEdits(normalizeToLF(text), input.edits, input.path);
  await fs.write(
    targetPath,
    Buffer.from(bom + (crlf ? updated.replaceAll("\n", "\r\n") : updated), "utf-8"),
    { overwrite: true, ...(version !== undefined ? { expectedVersion: version } : {}) },
    signal,
  );
  signal?.throwIfAborted();

  return [TextBlock.create({ text: `Successfully replaced ${input.edits.length} block(s) in ${input.path}.` })];
}

/**
 * Port of OpenAI Codex rust-v0.147.0 apply-patch invocation.rs verification and
 * lib.rs apply pass. Copyright 2025 OpenAI. Apache-2.0 portions and modification
 * notice: ../LICENSE.
 */

import { resolve } from "node:path";
import { resolveToolPath } from "@harness/executor-manager";
import type { FsService, OsFsPath } from "@harness/fs";
import { ApplyPatchError, invalidPatch } from "./error.ts";
import {
  deleteFile,
  joinPath,
  readFileText,
  removeFile,
  writeFileCreatingParents,
  writeFileText,
} from "./io.ts";
import { parsePatch } from "./parse.ts";
import { applyReplacements, computeReplacements, parseSourceFile } from "./text.ts";
import type {
  ApplyPatchFileChange,
  ParsedPatch,
  VerifiedFileChange,
  VerifiedFsFileChange,
  VerifiedFsPatch,
  VerifiedPatch,
} from "./types.ts";
import { decodeUtf8, utf8DecodeError } from "./utf8.ts";

export function verifyPatch(patch: ParsedPatch, cwd: string): VerifiedPatch {
  const base = resolve(cwd);
  const changes: VerifiedFileChange[] = [];
  const targets = new Set<string>();
  for (const hunk of patch.hunks) {
    const absPath = joinPath(base, hunk.path);
    if (targets.has(absPath)) {
      throw invalidPatch(`multiple operations target ${absPath}`);
    }
    targets.add(absPath);
    if (hunk.kind === "add") {
      changes.push({ kind: "add", path: hunk.path, absPath, content: hunk.content });
      continue;
    }
    if (hunk.kind === "delete") {
      readFileText(absPath, "Failed to read");
      changes.push({ kind: "delete", path: hunk.path, absPath });
      continue;
    }
    const original = readFileText(absPath, "Failed to read file to update");
    const source = parseSourceFile(original);
    const lines = source.lines.map((line) => line.text);
    const replacements = computeReplacements(lines, absPath, hunk.chunks);
    const content = applyReplacements(source, replacements);
    const moveAbsPath = hunk.moveTo === undefined ? undefined : joinPath(base, hunk.moveTo);
    changes.push({
      kind: "update",
      path: hunk.path,
      absPath,
      moveTo: hunk.moveTo,
      moveAbsPath,
      content,
    });
  }
  return { cwd: base, changes };
}

function toFileChange(change: VerifiedFileChange): ApplyPatchFileChange {
  if (change.kind === "update" && change.moveTo !== undefined) {
    return { path: change.path, kind: "update", moveTo: change.moveTo };
  }
  return { path: change.path, kind: change.kind };
}

export function applyPatch(verified: VerifiedPatch): ApplyPatchFileChange[] {
  if (verified.changes.length === 0) {
    throw new ApplyPatchError("No files were modified.");
  }
  for (const change of verified.changes) {
    if (change.kind === "add") {
      writeFileCreatingParents(change.absPath, change.content);
      continue;
    }
    if (change.kind === "delete") {
      deleteFile(change.absPath);
      continue;
    }
    if (change.moveAbsPath === undefined) {
      writeFileText(change.absPath, change.content);
      continue;
    }
    writeFileCreatingParents(change.moveAbsPath, change.content);
    removeFile(change.absPath, `Failed to remove original ${change.absPath}`);
  }
  return verified.changes.map((change) => toFileChange(change));
}

export function applyPatchFromText(text: string, cwd: string): ApplyPatchFileChange[] {
  return applyPatch(verifyPatch(parsePatch(text), cwd));
}

function resolveFsPatchPath(cwd: OsFsPath, rawPath: string): OsFsPath {
  if (rawPath.includes("\0")) {
    throw new ApplyPatchError(`'${rawPath}' is invalid`);
  }
  const resolved = resolveToolPath(rawPath, cwd);
  if (!resolved) {
    throw new ApplyPatchError(`'${rawPath}' is invalid`);
  }
  return resolved;
}

async function readFsFileText(
  fs: FsService,
  target: OsFsPath,
  context: string,
  signal?: AbortSignal,
): Promise<string> {
  let bytes: Uint8Array;
  try {
    bytes = (await fs.read(target, undefined, signal)).bytes;
  } catch (error) {
    throw new ApplyPatchError(
      `${context} ${target.display}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const decodeError = utf8DecodeError(bytes);
  if (decodeError !== undefined) {
    throw new ApplyPatchError(`${context} ${target.display}: ${decodeError}`);
  }
  return decodeUtf8(bytes);
}

export async function verifyPatchWithFs(
  fs: FsService,
  patch: ParsedPatch,
  cwd: OsFsPath,
  signal?: AbortSignal,
): Promise<VerifiedFsPatch> {
  const changes: VerifiedFsFileChange[] = [];
  const targets = new Set<string>();
  for (const hunk of patch.hunks) {
    const fsPath = resolveFsPatchPath(cwd, hunk.path);
    if (targets.has(fsPath.key)) {
      throw invalidPatch(`multiple operations target ${fsPath.display}`);
    }
    targets.add(fsPath.key);
    if (hunk.kind === "add") {
      changes.push({ kind: "add", path: hunk.path, fsPath, content: hunk.content });
      continue;
    }
    if (hunk.kind === "delete") {
      await readFsFileText(fs, fsPath, "Failed to read", signal);
      changes.push({ kind: "delete", path: hunk.path, fsPath });
      continue;
    }
    const original = await readFsFileText(fs, fsPath, "Failed to read file to update", signal);
    const source = parseSourceFile(original);
    const lines = source.lines.map((line) => line.text);
    const replacements = computeReplacements(lines, fsPath.display, hunk.chunks);
    const content = applyReplacements(source, replacements);
    const moveFsPath =
      hunk.moveTo === undefined ? undefined : resolveFsPatchPath(cwd, hunk.moveTo);
    changes.push({
      kind: "update",
      path: hunk.path,
      fsPath,
      moveTo: hunk.moveTo,
      moveFsPath,
      content,
    });
  }
  return { cwd, changes };
}

export async function applyPatchWithFs(
  fs: FsService,
  verified: VerifiedFsPatch,
  signal?: AbortSignal,
): Promise<ApplyPatchFileChange[]> {
  if (verified.changes.length === 0) {
    throw new ApplyPatchError("No files were modified.");
  }
  for (const change of verified.changes) {
    if (change.kind === "add") {
      try {
        await fs.write(
          change.fsPath,
          Buffer.from(change.content, "utf-8"),
          { create: true, overwrite: true },
          signal,
        );
      } catch (error) {
        throw new ApplyPatchError(
          `Failed to write file ${change.fsPath.display}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      continue;
    }
    if (change.kind === "delete") {
      try {
        const info = await fs.stat(change.fsPath, signal);
        if (info.type === "directory") {
          throw new ApplyPatchError(`Failed to delete file ${change.fsPath.display}: path is a directory`);
        }
        await fs.delete(change.fsPath, undefined, signal);
      } catch (error) {
        if (error instanceof ApplyPatchError) throw error;
        throw new ApplyPatchError(
          `Failed to delete file ${change.fsPath.display}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      continue;
    }
    if (change.moveFsPath === undefined) {
      try {
        await fs.write(
          change.fsPath,
          Buffer.from(change.content, "utf-8"),
          { overwrite: true },
          signal,
        );
      } catch (error) {
        throw new ApplyPatchError(
          `Failed to write file ${change.fsPath.display}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      continue;
    }
    try {
      await fs.write(
        change.moveFsPath,
        Buffer.from(change.content, "utf-8"),
        { create: true, overwrite: true },
        signal,
      );
    } catch (error) {
      throw new ApplyPatchError(
        `Failed to write file ${change.moveFsPath.display}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    try {
      await fs.delete(change.fsPath, undefined, signal);
    } catch (error) {
      throw new ApplyPatchError(
        `Failed to remove original ${change.fsPath.display}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return verified.changes.map((change) =>
    change.kind === "update" && change.moveTo !== undefined
      ? { path: change.path, kind: "update", moveTo: change.moveTo }
      : { path: change.path, kind: change.kind },
  );
}

export function formatPatchSummary(changes: readonly ApplyPatchFileChange[]): string {
  let summary = "Success. Updated the following files:\n";
  for (const change of changes) {
    if (change.kind === "add") summary += `A ${change.path}\n`;
  }
  for (const change of changes) {
    if (change.kind === "update") summary += `M ${change.moveTo ?? change.path}\n`;
  }
  for (const change of changes) {
    if (change.kind === "delete") summary += `D ${change.path}\n`;
  }
  return summary;
}

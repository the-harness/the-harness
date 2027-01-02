// Copyright 2025 OpenAI. Portions adapted from OpenAI Codex under Apache License 2.0 (see ../../LICENSE.codex and ../../../NOTICE).

import { readFile, stat } from "node:fs/promises";
import type { CwdService } from "@harness/cwd";

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function detectImageMimeType(bytes: Buffer): string | undefined {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  const header = bytes.subarray(0, 6).toString("ascii");
  if (header === "GIF87a" || header === "GIF89a") {
    return "image/gif";
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  return undefined;
}

export async function executeViewImage(cwdService: CwdService, path: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const absolutePath = cwdService.resolve(path);
  let fileStat;
  try {
    fileStat = await stat(absolutePath);
  } catch (error) {
    throw new Error(`unable to locate image at \`${path}\`: ${formatError(error)}`);
  }
  if (!fileStat.isFile()) {
    throw new Error(`image path \`${path}\` is not a file`);
  }
  let bytes: Buffer;
  try {
    bytes = await readFile(absolutePath);
  } catch (error) {
    throw new Error(`unable to read image at \`${path}\`: ${formatError(error)}`);
  }
  signal.throwIfAborted();
  const mimeType = detectImageMimeType(bytes);
  if (mimeType === undefined) {
    throw new Error("unable to process image: invalid or unsupported image data");
  }
  return { mimeType, data: bytes.toString("base64") };
}

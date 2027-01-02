// Copyright 2025 OpenAI. Portions adapted from OpenAI Codex under Apache License 2.0 (see ../LICENSE.codex and ../../NOTICE).

import { resolveToolPath } from "@harness/executor-manager";
import type { FsService, OsFsPath } from "@harness/fs";
import { ImageBlock, ToolResultMessage } from "@harness/llm";
import { ImageModality, ModelInputModalitiesField, type LlmModelInfo } from "@harness/model";
import type { ModelSelectionService } from "@harness/model-selection";
import { ZodToolDefinition } from "@harness/tool-call";
import { viewImageParameters, type ViewImageArgs } from "./parameters.ts";

const VIEW_IMAGE_DESCRIPTION =
  "View a local image file from the filesystem when visual inspection is needed. Use this for images already available on disk.";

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

export async function readImageWithFs(
  fs: FsService,
  cwd: OsFsPath,
  rawPath: string,
  signal: AbortSignal,
): Promise<{ mimeType: string; data: string }> {
  signal.throwIfAborted();
  const target = resolveToolPath(rawPath, cwd);
  if (!target) {
    throw new Error(`unable to locate image at \`${rawPath}\`: invalid path`);
  }
  let fileStat;
  try {
    fileStat = await fs.stat(target, signal);
  } catch (error) {
    throw new Error(`unable to locate image at \`${rawPath}\`: ${formatError(error)}`);
  }
  if (fileStat.type !== "file") {
    throw new Error(`image path \`${rawPath}\` is not a file`);
  }
  let bytes: Buffer;
  try {
    bytes = Buffer.from((await fs.read(target, undefined, signal)).bytes);
  } catch (error) {
    throw new Error(`unable to read image at \`${rawPath}\`: ${formatError(error)}`);
  }
  signal.throwIfAborted();
  const mimeType = detectImageMimeType(bytes);
  if (mimeType === undefined) {
    throw new Error("unable to process image: invalid or unsupported image data");
  }
  return { mimeType, data: bytes.toString("base64") };
}

export function supportsImageInput(info: LlmModelInfo | undefined): boolean {
  return info === undefined
    ? true
    : (info.get(ModelInputModalitiesField) ?? []).some((modality) => modality instanceof ImageModality);
}

export function createViewImageTool(
  modelSelection: ModelSelectionService,
  read: (input: ViewImageArgs, signal: AbortSignal) => Promise<{ mimeType: string; data: string }>,
) {
  return ZodToolDefinition.create({
    name: "view_image",
    description: VIEW_IMAGE_DESCRIPTION,
    parameters: viewImageParameters,
    async execute(input, ctx) {
      if (!supportsImageInput(modelSelection.model)) {
        throw new Error("view_image is not allowed because you do not support image inputs");
      }
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [ImageBlock.create({ ...(await read(input, ctx.abortSignal)), detail: "high" })],
      });
    },
  });
}

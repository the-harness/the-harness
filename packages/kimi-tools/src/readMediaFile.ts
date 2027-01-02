// Copyright (c) 2026 Moonshot AI. Portions adapted from Kimi Code under the MIT License (see ../LICENSE.kimi and ../../NOTICE).

import { defineSetup, inject } from "@harness/di";
import { FsError, FsUnsupportedError, type FsService, type FsStat, type OsFsPath } from "@harness/fs";
import { ImageBlock, TextBlock, ToolResultMessage, VideoBlock, type ContentBlock } from "@harness/llm";
import { ToolCallService } from "@harness/tool-call";
import { z } from "zod";
import { isSensitiveFile, useKimiFsTarget } from "./path.ts";
import { detectFileType, fsErrorMessage, MEDIA_SNIFF_BYTES } from "./read.ts";
import { kimiTool, renderPrompt } from "./tool.ts";

export const READ_MEDIA_FILE_TOOL_NAME = "ReadMediaFile";
export const MAX_MEDIA_MEGABYTES = 100;
const MAX_MEDIA_BYTES = MAX_MEDIA_MEGABYTES * 1024 * 1024;
const MAX_IMAGE_DECODE_BYTES = 64 * 1024 * 1024;
const MAX_IMAGE_EDGE_PX = 2000;
const READ_IMAGE_BYTE_BUDGET = 256 * 1024;

const READ_MEDIA_DESCRIPTION_TEMPLATE =
  [
    "Read media content from a file.",
    "",
    "Any reported local attachment path belongs to the server; external converters must be able to access that filesystem.",
    "",
    "- Read multiple files in parallel when possible.",
    "- After generating or editing media via commands or scripts, read the result back before continuing.",
    "- Maximum size: ${MAX_MEDIA_MEGABYTES}MB.",
    "",
    "**Capabilities**",
  ].join("\n") + "\n";

const READ_MEDIA_DESCRIPTION = `${renderPrompt(READ_MEDIA_DESCRIPTION_TEMPLATE, {
  MAX_MEDIA_MEGABYTES,
})}\n- This tool supports image and video files.`;

export const readMediaFileParameters = z.object({
  path: z
    .string()
    .describe(
      "Path to an image or video file, or a kimi-file:// attachment reference in the current session. Relative filesystem paths resolve against the working directory; a path outside the working directory must be absolute. Directories and text files are not supported.",
    ),
  region: z
    .object({
      x: z.number().int().min(0).describe("Left edge of the crop, in original-image pixels."),
      y: z.number().int().min(0).describe("Top edge of the crop, in original-image pixels."),
      width: z.number().int().min(1).describe("Crop width, in original-image pixels."),
      height: z.number().int().min(1).describe("Crop height, in original-image pixels."),
    })
    .optional()
    .describe(
      "Images only: view just this rectangle of the image (original-image pixel coordinates). Use after a downsampled full view to inspect fine detail — a region within the size limits is delivered at full fidelity.",
    ),
  full_resolution: z
    .boolean()
    .optional()
    .describe(
      "Images only: skip the default downscaling and view at native resolution. Fails with an explicit error when the payload would exceed the per-image byte limit; use region for files that large.",
    ),
});

interface ImageDimensions {
  readonly width: number;
  readonly height: number;
  readonly transposed?: boolean;
}

type ImageDeliveryKind = "untouched" | "full";

function startsWithBytes(buf: Buffer, prefix: Buffer | readonly number[]): boolean {
  const needle = Buffer.isBuffer(prefix) ? prefix : Buffer.from(prefix);
  if (buf.length < needle.length) return false;
  for (let i = 0; i < needle.length; i += 1) {
    if (buf[i] !== needle[i]) return false;
  }
  return true;
}

function readExifOrientation(buf: Buffer, start: number, end: number): number | null {
  const boundedEnd = Math.min(end, buf.length);
  if (start + 6 > boundedEnd || buf.toString("latin1", start, start + 6) !== "Exif\0\0") {
    return null;
  }
  const tiff = start + 6;
  if (tiff + 8 > boundedEnd) return null;
  const byteOrder = buf.toString("latin1", tiff, tiff + 2);
  const le = byteOrder === "II";
  if (!le && byteOrder !== "MM") return null;
  const u16 = (offset: number): number => (le ? buf.readUInt16LE(offset) : buf.readUInt16BE(offset));
  const u32 = (offset: number): number => (le ? buf.readUInt32LE(offset) : buf.readUInt32BE(offset));
  if (u16(tiff + 2) !== 42) return null;
  const ifd = tiff + u32(tiff + 4);
  if (ifd + 2 > boundedEnd) return null;
  const entryCount = u16(ifd);
  for (let i = 0; i < entryCount; i += 1) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > boundedEnd) return null;
    if (u16(entry) === 0x0112) {
      const value = u16(entry + 8);
      return value >= 1 && value <= 8 ? value : null;
    }
  }
  return null;
}

function sniffImageDimensions(data: Buffer): ImageDimensions | null {
  if (
    startsWithBytes(data, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) &&
    data.length >= 24
  ) {
    return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  }

  if (
    (startsWithBytes(data, Buffer.from("GIF87a")) || startsWithBytes(data, Buffer.from("GIF89a"))) &&
    data.length >= 10
  ) {
    return { width: data.readUInt16LE(6), height: data.readUInt16LE(8) };
  }

  if (startsWithBytes(data, Buffer.from("BM")) && data.length >= 26) {
    return { width: data.readInt32LE(18), height: Math.abs(data.readInt32LE(22)) };
  }

  if (startsWithBytes(data, Buffer.from("RIFF")) && data.length >= 30) {
    const fourCc = data.subarray(12, 16).toString("latin1");
    if (fourCc === "VP8 ") {
      return { width: data.readUInt16LE(26) & 0x3fff, height: data.readUInt16LE(28) & 0x3fff };
    }
    if (fourCc === "VP8L" && data.length >= 25) {
      const bits = data.readUInt32LE(21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
    if (fourCc === "VP8X") {
      const width = 1 + (data[24]! | (data[25]! << 8) | (data[26]! << 16));
      const height = 1 + (data[27]! | (data[28]! << 8) | (data[29]! << 16));
      return { width, height };
    }
  }

  if (startsWithBytes(data, [0xff, 0xd8])) {
    let orientation: number | null = null;
    let offset = 2;
    while (offset + 9 < data.length) {
      if (data[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = data[offset + 1]!;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const height = data.readUInt16BE(offset + 5);
        const width = data.readUInt16BE(offset + 7);
        return orientation !== null && orientation >= 5
          ? { width: height, height: width, transposed: true }
          : { width, height };
      }
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2;
        continue;
      }
      const segmentLength = data.readUInt16BE(offset + 2);
      if (segmentLength < 2) break;
      if (marker === 0xe1 && orientation === null) {
        orientation = readExifOrientation(data, offset + 4, offset + 2 + segmentLength);
      }
      offset += 2 + segmentLength;
    }
  }

  return null;
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${String(Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function buildMediaNote(input: {
  readonly kind: "image" | "video";
  readonly mimeType: string;
  readonly byteSize: number;
  readonly dimensions: ImageDimensions | null;
  readonly delivery?: ImageDeliveryKind;
}): string {
  const parts: string[] = [
    `Read ${input.kind} file.`,
    `Mime type: ${input.mimeType}.`,
    `Size: ${String(input.byteSize)} bytes.`,
  ];
  if (input.kind === "image" && input.dimensions !== null) {
    parts.push(
      `Original dimensions: ${String(input.dimensions.width)}x${String(input.dimensions.height)} pixels.`,
    );
  }
  if (input.delivery === "full") {
    parts.push("Shown at native resolution; no downscaling applied.");
  }
  if (input.kind === "image" && input.dimensions !== null) {
    parts.push(
      "If you need to output coordinates, output relative coordinates first and compute absolute coordinates using the original image size.",
    );
  }
  parts.push(
    "If you generate or edit images or videos via commands or scripts, read the result back immediately before continuing.",
  );
  return `<system>${parts.join(" ")}</system>`;
}

function buildImageDeliveryLimitError(input: {
  readonly finalBytes: number;
  readonly readByteBudget: number;
  readonly maxEdge: number;
}): string {
  return (
    `Image is too large to send safely after compression (${String(input.finalBytes)} bytes; ` +
    `limit ${String(input.readByteBudget)} bytes and ${String(input.maxEdge)}px on the longest edge). ` +
    "The original image was not sent to the model. Do not retry the same file unchanged. " +
    "Use Bash or an available image-processing tool to create a smaller copy within both limits, " +
    "then call ReadMediaFile on the smaller copy."
  );
}

function buildImageDecodeLimitError(finalBytes: number): string {
  return (
    `Image is too large to process safely for region or full_resolution (${String(finalBytes)} bytes; ` +
    `safe decode limit ${String(MAX_IMAGE_DECODE_BYTES)} bytes). ` +
    "The original image was not sent to the model. Do not retry the same file unchanged. " +
    "Use Bash or an available image-processing tool to create a smaller copy or crop the needed " +
    "region into a separate image, then call ReadMediaFile on the resulting file."
  );
}

function buildFullResolutionLimitError(
  path: string,
  finalBytes: number,
  inlineByteBudget: number,
): string {
  return (
    `"${path}" is ${String(finalBytes)} bytes (${formatByteSize(finalBytes)}), ` +
    `over the ${String(inlineByteBudget)}-byte (${formatByteSize(inlineByteBudget)}) ` +
    "per-image limit, so full_resolution cannot be honored. " +
    "Use region to view a crop at full fidelity instead."
  );
}

async function readHead(
  fs: FsService,
  target: OsFsPath,
  displayPath: string,
  signal?: AbortSignal,
): Promise<Buffer> {
  try {
    try {
      const stream = await fs.readStream(target, signal);
      const reader = stream.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        while (total < MEDIA_SNIFF_BYTES) {
          const { value, done } = await reader.read();
          if (done || !value) break;
          const needed = Math.min(value.byteLength, MEDIA_SNIFF_BYTES - total);
          chunks.push(needed === value.byteLength ? value : value.subarray(0, needed));
          total += needed;
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
      return Buffer.concat(chunks, total);
    } catch (error) {
      if (error instanceof FsError && error.reason instanceof FsUnsupportedError) {
        return Buffer.from((await fs.read(target, undefined, signal)).bytes).subarray(
          0,
          MEDIA_SNIFF_BYTES,
        );
      }
      throw error;
    }
  } catch (error) {
    throw new Error(`Failed to read ${displayPath}: ${fsErrorMessage(error)}`);
  }
}

async function readWhole(
  fs: FsService,
  target: OsFsPath,
  displayPath: string,
  signal?: AbortSignal,
): Promise<Buffer> {
  try {
    return Buffer.from((await fs.read(target, undefined, signal)).bytes);
  } catch (error) {
    throw new Error(`Failed to read ${displayPath}: ${fsErrorMessage(error)}`);
  }
}

async function fileStat(
  fs: FsService,
  target: OsFsPath,
  displayPath: string,
  signal?: AbortSignal,
): Promise<FsStat> {
  try {
    return await fs.stat(target, signal);
  } catch (error) {
    throw new Error(`Failed to read ${displayPath}: ${fsErrorMessage(error)}`);
  }
}

export const useReadMediaFileTool = defineSetup(() => {
  const { fs, resolvePath } = useKimiFsTarget();
  inject(ToolCallService).useTool(
    kimiTool({
      name: READ_MEDIA_FILE_TOOL_NAME,
      description: READ_MEDIA_DESCRIPTION,
      parameters: readMediaFileParameters,
      async execute(args, ctx) {
        const abortSignal = ctx.abortSignal;
        if (args.path.length === 0) throw new Error("File path cannot be empty.");
        const target = resolvePath(args.path, "read");
        if (isSensitiveFile(target.path)) {
          throw new Error(
            `"${args.path}" matches a sensitive-file pattern (env / credential / SSH key). Access is blocked to protect secrets.`,
          );
        }

        const header = await readHead(fs, target, args.path, abortSignal);
        const fileType = detectFileType(target.path, header, "media");
        if (fileType.kind === "text") {
          throw new Error(`"${args.path}" is a text file. Use Read to read text files.`);
        }
        if (fileType.kind === "unknown") {
          throw new Error(
            `"${args.path}" is not a supported image or video file. Use Read for text files, or Bash or an MCP tool for other binary formats.`,
          );
        }

        const info = await fileStat(fs, target, args.path, abortSignal);
        if (info.size === 0) throw new Error(`"${args.path}" is empty.`);
        if (info.size > MAX_MEDIA_BYTES) {
          throw new Error(
            `"${args.path}" is ${String(info.size)} bytes, which exceeds the maximum ${String(MAX_MEDIA_MEGABYTES)}MB for media files.`,
          );
        }

        if (fileType.kind === "video" && (args.region !== undefined || args.full_resolution === true)) {
          throw new Error("region and full_resolution apply only to image files.");
        }
        if (
          fileType.kind === "image" &&
          info.size > MAX_IMAGE_DECODE_BYTES &&
          (args.region !== undefined || args.full_resolution === true)
        ) {
          throw new Error(buildImageDecodeLimitError(info.size));
        }
        if (
          fileType.kind === "image" &&
          args.region === undefined &&
          args.full_resolution === true &&
          info.size > READ_IMAGE_BYTE_BUDGET
        ) {
          throw new Error(
            buildFullResolutionLimitError(args.path, info.size, READ_IMAGE_BYTE_BUDGET),
          );
        }
        if (
          fileType.kind === "image" &&
          args.region === undefined &&
          args.full_resolution !== true &&
          info.size > MAX_IMAGE_DECODE_BYTES &&
          info.size > READ_IMAGE_BYTE_BUDGET
        ) {
          throw new Error(
            buildImageDeliveryLimitError({
              finalBytes: info.size,
              readByteBudget: READ_IMAGE_BYTE_BUDGET,
              maxEdge: MAX_IMAGE_EDGE_PX,
            }),
          );
        }
        // harness has no image codec dependency to crop by region.
        if (fileType.kind === "image" && args.region !== undefined) {
          throw new Error(
            `Cannot read region from "${args.path}": image cropping is not supported.`,
          );
        }

        const data = await readWhole(fs, target, args.path, abortSignal);
        const dimensions = fileType.kind === "image" ? sniffImageDimensions(data) : null;
        const delivery: ImageDeliveryKind | undefined =
          fileType.kind === "image"
            ? args.full_resolution === true
              ? "full"
              : "untouched"
            : undefined;

        const filename = target.basename;
        const tag = fileType.kind === "image" ? "image" : "video";
        const mediaPart =
          fileType.kind === "image"
            ? ImageBlock.create({
                mimeType: fileType.mimeType,
                data: data.toString("base64"),
                filename,
              })
            : VideoBlock.create({
                mimeType: fileType.mimeType,
                data: data.toString("base64"),
                filename,
              });
        const output: readonly ContentBlock[] = [
          TextBlock.create({ text: `<${tag} path="${target.display}">` }),
          mediaPart,
          TextBlock.create({ text: `</${tag}>` }),
          TextBlock.create({
            text: buildMediaNote({
              kind: fileType.kind,
              mimeType: fileType.mimeType,
              byteSize: info.size,
              dimensions,
              delivery,
            }),
          }),
        ];
        return ToolResultMessage.create({
          toolCallId: ctx.callId,
          toolName: ctx.toolName,
          content: [...output],
        });
      },
    }));
});

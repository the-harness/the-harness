// Copyright (c) 2025 Mario Zechner. Portions adapted from pi under the MIT License (see ../LICENSE.pi and ../../NOTICE).

import { constants } from "node:fs";
import { access, readFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import {
  AudioBlock,
  DocumentBlock,
  ImageBlock,
  TextBlock,
  VideoBlock,
  type ContentBlock,
} from "@harness/llm";
import { resolvePiPath, type PiPathResolver } from "../path.ts";
import { DEFAULT_MAX_BYTES, formatSize, truncateHead } from "../truncate.ts";

const IMAGE_MIME_BY_SIGNATURE: ReadonlyArray<readonly [RegExp, string]> = [
  [/^\x89PNG\r\n\x1a\n/, "image/png"],
  [/^\xff\xd8\xff/, "image/jpeg"],
  [/^RIFF[\s\S]{4}WEBP/, "image/webp"],
  [/^GIF8[79]a/, "image/gif"],
];

const VIDEO_MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
};

const AUDIO_MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".opus": "audio/opus",
  ".m4a": "audio/mp4",
  ".flac": "audio/flac",
};

const DOCUMENT_MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".pdf": "application/pdf",
};

function isBmp(bytes: Buffer): boolean {
  if (bytes.length < 26 || bytes.readUInt16BE(0) !== 0x424d) return false;
  const pixels = bytes.readUInt32LE(10);
  const size = bytes.readUInt32LE(14);
  if (
    ![12, 40, 52, 56, 64, 108, 124].includes(size) ||
    pixels < 14 + size ||
    pixels >= bytes.length
  ) {
    return false;
  }
  const planes = size === 12 ? 22 : 26;
  return (
    bytes.readUInt16LE(planes) === 1 && [1, 4, 8, 16, 24, 32].includes(bytes.readUInt16LE(planes + 2))
  );
}

function readMediaBlocks(filePath: string, bytes: Buffer): readonly ContentBlock[] | undefined {
  const ext = extname(filePath).toLowerCase();
  const filename = basename(filePath);
  const sizeLabel = formatSize(bytes.byteLength);

  const header = bytes.subarray(0, 12).toString("latin1");
  const imageMime =
    IMAGE_MIME_BY_SIGNATURE.find(([signature]) => signature.test(header))?.[1] ??
    (isBmp(bytes) ? "image/bmp" : undefined);
  if (imageMime !== undefined) {
    return [
      TextBlock.create({ text: `Read image file [${imageMime}]` }),
      ImageBlock.create({ mimeType: imageMime, data: bytes.toString("base64"), filename }),
    ];
  }

  const videoMime = VIDEO_MIME_BY_EXT[ext];
  if (videoMime !== undefined) {
    return [
      TextBlock.create({ text: `[Video "${filename}" (${videoMime}, ${sizeLabel})]` }),
      VideoBlock.create({ mimeType: videoMime, data: bytes.toString("base64"), filename }),
    ];
  }

  const audioMime = AUDIO_MIME_BY_EXT[ext];
  if (audioMime !== undefined) {
    return [
      TextBlock.create({ text: `[Audio "${filename}" (${audioMime}, ${sizeLabel})]` }),
      AudioBlock.create({ mimeType: audioMime, data: bytes.toString("base64"), filename }),
    ];
  }

  const docMime = DOCUMENT_MIME_BY_EXT[ext];
  if (docMime !== undefined) {
    return [
      TextBlock.create({ text: `[Document "${filename}" (${docMime}, ${sizeLabel})]` }),
      DocumentBlock.create({ mimeType: docMime, data: bytes.toString("base64"), filename }),
    ];
  }

  return undefined;
}

export async function executeRead(
  cwd: PiPathResolver,
  input: { readonly path: string; readonly offset?: number; readonly limit?: number },
  signal?: AbortSignal,
): Promise<readonly ContentBlock[]> {
  signal?.throwIfAborted();
  const absolutePath = resolvePiPath(input.path, cwd);
      await access(absolutePath, constants.R_OK);
      signal?.throwIfAborted();

      const rawBytes = await readFile(absolutePath);
      signal?.throwIfAborted();

      const mediaBlocks = readMediaBlocks(absolutePath, rawBytes);
      if (mediaBlocks !== undefined) {
        return mediaBlocks;
      }

      const content = rawBytes.toString("utf-8");
      const allLines = content.split("\n");
      const totalFileLines = allLines.length;
      const startLine = input.offset !== undefined ? Math.max(0, Math.trunc(input.offset) - 1) : 0;
      const startLineDisplay = startLine + 1;

      if (startLine >= totalFileLines) {
        throw new Error(`Offset ${input.offset} is beyond end of file (${totalFileLines} lines total)`);
      }

      const endLine =
        input.limit !== undefined
          ? Math.min(startLine + Math.trunc(input.limit), totalFileLines)
          : undefined;
      const selected = allLines.slice(startLine, endLine).join("\n");
      const truncation = truncateHead(selected);

      if (truncation.firstLineExceedsLimit) {
        const firstLineSize = formatSize(Buffer.byteLength(allLines[startLine] ?? "", "utf-8"));
        return [
          TextBlock.create({
            text: `[Line ${startLineDisplay} is ${firstLineSize}, exceeds ${formatSize(DEFAULT_MAX_BYTES)} limit. Use bash: sed -n '${startLineDisplay}p' ${input.path} | head -c ${DEFAULT_MAX_BYTES}]`,
          }),
        ];
      }

      if (truncation.truncated) {
        const endLineDisplay = startLineDisplay + truncation.outputLines - 1;
        const nextOffset = endLineDisplay + 1;
        const suffix =
          truncation.truncatedBy === "lines" ? "" : ` (${formatSize(DEFAULT_MAX_BYTES)} limit)`;
        return [
          TextBlock.create({
            text: `${truncation.content}\n\n[Showing lines ${startLineDisplay}-${endLineDisplay} of ${totalFileLines}${suffix}. Use offset=${nextOffset} to continue.]`,
          }),
        ];
      }

      if (endLine !== undefined && endLine < totalFileLines) {
        const remaining = totalFileLines - endLine;
        return [
          TextBlock.create({
            text: `${truncation.content}\n\n[${remaining} more lines in file. Use offset=${endLine + 1} to continue.]`,
          }),
        ];
      }

  return [TextBlock.create({ text: truncation.content })];
}

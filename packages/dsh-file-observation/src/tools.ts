import { extname } from "node:path";
import { CwdService } from "@harness/cwd";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { dshTool } from "@harness/dsh-tool";
import { ExecutorTarget, resolveToolPath } from "@harness/executor-manager";
import { FsService, OsFsPath, type FsExecutorId } from "@harness/fs";
import { HarnessIdentityService } from "@harness/harness-identity";
import { ImageBlock, TextBlock, ToolResultMessage } from "@harness/llm";
import { ToolCallService } from "@harness/tool-call";
import { z } from "zod";
import { DshFileObservationService } from "./service.ts";

function useDshTarget() {
  const fs = inject(FsService);
  const harnessId = inject(HarnessIdentityService).id;
  const target = optionalInject(ExecutorTarget);
  const cwd = target ? target.cwd : inject(CwdService).cwd;
  const cwdPath = OsFsPath.create({
    harnessId,
    ...(target && target.executorId !== "local"
      ? { executorId: target.executorId as FsExecutorId }
      : {}),
    path: cwd,
  });
  return { fs, cwdPath };
}

const READ_LIMIT = 2000;
const READ_MAX_LINE_LENGTH = 2000;
const READ_MAX_BYTES = 50 * 1024;

function resolveDisplayPath(
  cwd: OsFsPath,
  filePath: string,
): { target: OsFsPath; displayPath: string } {
  const target = resolveToolPath(filePath, cwd);
  if (!target) {
    throw new Error(`invalid path "${filePath}"`);
  }
  const rel = target.relativeTo(cwd);
  const displayPath = rel !== undefined && rel.length > 0 ? rel : target.display;
  return { target, displayPath };
}

function truncateLine(line: string, maxLength: number): string {
  if (line.length <= maxLength) return line;
  return `${line.slice(0, maxLength)}... (line truncated to ${maxLength} chars)`;
}

export const readParameters = z.object({
  file_path: z.string().describe("Path to read, resolved by the filesystem backend."),
  offset: z.number().optional().describe("1-based first line to return. Defaults to 1."),
  limit: z
    .number()
    .optional()
    .describe(`Maximum number of lines to return. Defaults to ${READ_LIMIT}.`),
});

export const writeParameters = z.object({
  file_path: z
    .string()
    .describe(
      "Path to write, resolved by the filesystem backend. Provide `file_path` before `content` in the arguments.",
    ),
  content: z.string().describe("Full UTF-8 text content to write."),
});

export const editParameters = z.object({
  file_path: z
    .string()
    .describe(
      "Path to edit, resolved by the filesystem backend. Provide `file_path` before `old_string` and `new_string` in the arguments.",
    ),
  old_string: z.string().describe("Literal text to replace."),
  new_string: z
    .string()
    .describe("Literal replacement text. Use an empty string to delete the match."),
  replace_all: z
    .boolean()
    .optional()
    .describe("Replace all matches. Defaults to false; when false, old_string must appear exactly once."),
});

export const readImageParameters = z.object({
  file_path: z.string().describe("Path to the image file, resolved by the filesystem backend."),
});

export const useReadFileTool = defineSetup(() => {
  const { fs, cwdPath: cwd } = useDshTarget();
  const obs = optionalInject(DshFileObservationService);
  inject(ToolCallService).useTool(
    dshTool({
      name: "read",
    description: "Read a UTF-8 text file and return line-numbered content.",
    parameters: readParameters,
    skipSpill: true,
    async execute(args, ctx) {
      const abortSignal = ctx.abortSignal;
      if (!args.file_path) throw new Error("file_path must be a non-empty string");
      const offset = args.offset ?? 1;
      const limit = args.limit ?? READ_LIMIT;
      if (!Number.isInteger(offset) || offset < 1) {
        throw new Error("offset must be a positive integer");
      }
      if (!Number.isInteger(limit) || limit < 1) {
        throw new Error("limit must be a positive integer");
      }
      if (limit > READ_LIMIT) {
        throw new Error(`limit must be less than or equal to ${READ_LIMIT}`);
      }

      const { target, displayPath } = resolveDisplayPath(cwd, args.file_path);
      let fileStat;
      try {
        fileStat = await fs.stat(target, abortSignal);
      } catch {
        throw new Error(`cannot read "${displayPath}": not found`);
      }
      if (fileStat.type !== "file") {
        throw new Error(`cannot read "${displayPath}": not a regular file`);
      }

      const raw = Buffer.from((await fs.read(target, undefined, abortSignal)).bytes).toString("utf8");
      const allLines = raw.length === 0 ? [] : raw.split(/\r?\n/);
      const totalLines = allLines.length;

      if (totalLines > 0 && offset > totalLines) {
        throw new Error(
          `offset ${offset} is out of range for "${displayPath}" (${totalLines} lines)`,
        );
      }

      const selected: { number: number; text: string }[] = [];
      let bytes = 0;
      let truncatedByBytes = false;
      const startIdx = offset - 1;
      const maxIdx = Math.min(totalLines, startIdx + limit);

      for (let i = startIdx; i < maxIdx; i += 1) {
        const formatted = `${i + 1}: ${truncateLine(allLines[i]!, READ_MAX_LINE_LENGTH)}`;
        const lineBytes = Buffer.byteLength(formatted, "utf8") + (selected.length > 0 ? 1 : 0);
        if (selected.length > 0 && bytes + lineBytes > READ_MAX_BYTES) {
          truncatedByBytes = true;
          break;
        }
        selected.push({ number: i + 1, text: truncateLine(allLines[i]!, READ_MAX_LINE_LENGTH) });
        bytes += lineBytes;
      }

      obs?.recordObserved(target.key, fileStat.mtimeMs);
      obs?.notifyTouch({ path: target.key, operation: "read" });

      const endLine = selected.length > 0 ? selected.at(-1)!.number : offset - 1;
      let footer: string;
      if (truncatedByBytes) {
        footer = `(Output capped. Showing lines ${offset}-${endLine}. Use offset=${endLine + 1} to continue.)`;
      } else if (endLine < totalLines) {
        footer = `(Showing lines ${offset}-${endLine} of ${totalLines}. Use offset=${endLine + 1} to continue.)`;
      } else {
        footer = `(End of file - total ${totalLines} lines)`;
      }

      const numbered = selected.map((l) => `${l.number}: ${l.text}`).join("\n");
      const body = selected.length > 0 ? `${numbered}\n\n${footer}` : footer;
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [
          TextBlock.create({
            text: `<path>${displayPath}</path>\n<type>file</type>\n<content>\n${body}\n</content>`,
          }),
        ],
      });
    },
  }));
});

export const useWriteFileTool = defineSetup(() => {
  const { fs, cwdPath: cwd } = useDshTarget();
  const obs = optionalInject(DshFileObservationService);
  inject(ToolCallService).useTool(
    dshTool({
      name: "write",
    description: "Create or fully replace a UTF-8 text file.",
    parameters: writeParameters,
    async execute(args, ctx) {
      const abortSignal = ctx.abortSignal;
      if (!args.file_path) throw new Error("file_path must be a non-empty string");
      const { target, displayPath } = resolveDisplayPath(cwd, args.file_path);

      let existingStat;
      try {
        existingStat = await fs.stat(target, abortSignal);
      } catch {
        existingStat = undefined;
      }

      if (existingStat !== undefined) {
        if (obs && !obs.hasObserved(target.key)) {
          throw new Error(
            `cannot modify "${displayPath}": file has not been read — read the file, then retry`,
          );
        }
        if (obs && obs.isStale(target.key, existingStat.mtimeMs)) {
          throw new Error(
            `cannot modify "${displayPath}": file changed since it was last read — re-read the file, then retry`,
          );
        }
      }

      const written = await fs.write(
        target,
        Buffer.from(args.content, "utf8"),
        { create: true, overwrite: true },
        abortSignal,
      );
      obs?.recordObserved(target.key, written.mtimeMs);
      obs?.notifyTouch({ path: target.key, operation: "write" });

      const verb = existingStat === undefined ? "Created" : "Updated";
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [
          TextBlock.create({
            text: `<path>${displayPath}</path>\n<type>file</type>\n<content>\n${verb} file\n</content>`,
          }),
        ],
      });
    },
  }));
});

export const useEditFileTool = defineSetup(() => {
  const { fs, cwdPath: cwd } = useDshTarget();
  const obs = optionalInject(DshFileObservationService);
  inject(ToolCallService).useTool(
    dshTool({
      name: "edit",
    description: "Edit an existing UTF-8 text file by replacing literal text.",
    parameters: editParameters,
    async execute(args, ctx) {
      const abortSignal = ctx.abortSignal;
      if (!args.file_path) throw new Error("file_path must be a non-empty string");
      if (!args.old_string) throw new Error("old_string must be a non-empty string");
      if (args.old_string === args.new_string) {
        throw new Error("old_string and new_string must differ");
      }

      const { target, displayPath } = resolveDisplayPath(cwd, args.file_path);
      let existingStat;
      try {
        existingStat = await fs.stat(target, abortSignal);
      } catch {
        throw new Error(`cannot edit "${displayPath}": not found`);
      }
      if (existingStat.type !== "file") {
        throw new Error(`cannot edit "${displayPath}": not a regular file`);
      }

      if (obs && !obs.hasObserved(target.key)) {
        throw new Error(
          `cannot modify "${displayPath}": file has not been read — read the file, then retry`,
        );
      }
      if (obs && obs.isStale(target.key, existingStat.mtimeMs)) {
        throw new Error(
          `cannot modify "${displayPath}": file changed since it was last read — re-read the file, then retry`,
        );
      }

      const readResult = await fs.read(target, undefined, abortSignal);
      const content = Buffer.from(readResult.bytes).toString("utf8");
      const occurrences = countOccurrences(content, args.old_string);
      if (occurrences === 0) {
        throw new Error(`cannot edit "${displayPath}": old_string not found`);
      }
      if (!args.replace_all && occurrences > 1) {
        throw new Error(
          `cannot edit "${displayPath}": old_string matched ${occurrences} times (use replace_all: true or provide more context)`,
        );
      }

      const updated = args.replace_all
        ? content.split(args.old_string).join(args.new_string)
        : content.replace(args.old_string, () => args.new_string);

      const written = await fs.write(
        target,
        Buffer.from(updated, "utf8"),
        {
          overwrite: true,
          ...(readResult.version !== undefined ? { expectedVersion: readResult.version } : {}),
        },
        abortSignal,
      );
      obs?.recordObserved(target.key, written.mtimeMs);
      obs?.notifyTouch({ path: target.key, operation: "edit" });

      const text = args.replace_all
        ? `The file ${displayPath} has been updated. All occurrences were successfully replaced.`
        : `The file ${displayPath} has been updated successfully.`;
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [TextBlock.create({ text })],
      });
    },
  }));
});

export const useReadImageTool = defineSetup(() => {
  const { fs, cwdPath: cwd } = useDshTarget();
  inject(ToolCallService).useTool(
    dshTool({
      name: "read_image",
    description:
      "Read a PNG/JPEG/WebP/GIF file and return the image itself. Large images are downscaled automatically; do not install image libraries or create thumbnails to inspect an image.",
    parameters: readImageParameters,
    skipSpill: true,
    async execute(args, ctx) {
      const abortSignal = ctx.abortSignal;
      if (!args.file_path) throw new Error("file_path must be a non-empty string");
      const { target, displayPath } = resolveDisplayPath(cwd, args.file_path);

      const ext = extname(target.basename).toLowerCase();
      const allowedExt = new Set(["", ".png", ".jpg", ".jpeg", ".webp", ".gif"]);
      if (!allowedExt.has(ext)) {
        throw new Error(
          `cannot read "${args.file_path}": the ${ext} extension does not declare a supported image format; read_image accepts PNG/JPEG/WebP/GIF files, including extension-less files in those formats`,
        );
      }

      let buf: Buffer;
      try {
        buf = Buffer.from((await fs.read(target, undefined, abortSignal)).bytes);
      } catch {
        throw new Error(`cannot read "${displayPath}": not found`);
      }

      const info = inspectImage(buf);
      if (!info) {
        throw new Error(
          `cannot read "${displayPath}": the file content is not a supported image format; read_image accepts PNG/JPEG/WebP/GIF`,
        );
      }

      const header = `<path>${displayPath}</path>\n<type>image</type>\n<content>\n${info.mediaType} image, ${info.width}x${info.height} px, ${buf.length} bytes\n</content>`;
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [
          TextBlock.create({ text: header }),
          ImageBlock.create({
            data: buf.toString("base64"),
            mimeType: info.mediaType,
          }),
        ],
      });
    },
  }));
});

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let pos = 0;
  while (true) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) break;
    count += 1;
    pos = idx + needle.length;
  }
  return count;
}

function inspectImage(
  buf: Buffer,
): { readonly mediaType: string; readonly width: number; readonly height: number } | undefined {
  if (
    buf.length >= 24 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return {
      mediaType: "image/png",
      width: buf.readUInt32BE(16),
      height: buf.readUInt32BE(20),
    };
  }
  if (
    buf.length >= 10 &&
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38
  ) {
    return {
      mediaType: "image/gif",
      width: buf.readUInt16LE(6),
      height: buf.readUInt16LE(8),
    };
  }
  if (
    buf.length >= 30 &&
    buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WEBP"
  ) {
    const chunk = buf.toString("ascii", 12, 16);
    if (chunk === "VP8 " && buf.length >= 30) {
      return {
        mediaType: "image/webp",
        width: buf.readUInt16LE(26) & 0x3fff,
        height: buf.readUInt16LE(28) & 0x3fff,
      };
    }
    if (chunk === "VP8L" && buf.length >= 25) {
      const bits = buf.readUInt32LE(21);
      return {
        mediaType: "image/webp",
        width: (bits & 0x3fff) + 1,
        height: ((bits >> 14) & 0x3fff) + 1,
      };
    }
    if (chunk === "VP8X" && buf.length >= 30) {
      return {
        mediaType: "image/webp",
        width: (buf.readUIntLE(24, 3) & 0xffffff) + 1,
        height: (buf.readUIntLE(27, 3) & 0xffffff) + 1,
      };
    }
    return { mediaType: "image/webp", width: 0, height: 0 };
  }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buf.length) {
      if (buf[offset] !== 0xff) break;
      const marker = buf[offset + 1]!;
      const len = buf.readUInt16BE(offset + 2);
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        return {
          mediaType: "image/jpeg",
          height: buf.readUInt16BE(offset + 5),
          width: buf.readUInt16BE(offset + 7),
        };
      }
      if (len < 2) break;
      offset += 2 + len;
    }
    return { mediaType: "image/jpeg", width: 0, height: 0 };
  }
  return undefined;
}

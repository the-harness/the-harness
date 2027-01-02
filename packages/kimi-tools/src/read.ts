// Copyright (c) 2026 Moonshot AI. Portions adapted from Kimi Code under the MIT License (see ../LICENSE.kimi and ../../NOTICE).

import { defineSetup, inject } from "@harness/di";
import { FsError, FsNotFoundError, FsUnsupportedError, type FsService, type FsStat, type OsFsPath } from "@harness/fs";
import { TextBlock, ToolResultMessage } from "@harness/llm";
import { ToolCallService } from "@harness/tool-call";
import { z } from "zod";
import { isSensitiveFile, useKimiFsTarget } from "./path.ts";
import { kimiTool, renderPrompt } from "./tool.ts";

const DEFAULT_MAX_CHARS = 100_000;
const DEFAULT_MAX_CHARS_LIMIT = 100_000;
const TRANSCODE_MAX_BYTES = 10 * 1024 * 1024;
const RANGE_STATUS_TOKENS = 256;
const TOOL_ERROR_STATUS = "<system>ERROR: Tool execution failed.</system>";
const TOOL_EMPTY_STATUS = "<system>Tool output is empty.</system>";

export const MEDIA_SNIFF_BYTES = 512;
const READ_MEDIA_FILE_TOOL_NAME = "ReadMediaFile";

const READ_DESCRIPTION_TEMPLATE =
  [
    "Read a UTF-8 or UTF-16 text file from the active environment's filesystem, or a `kimi-file://` attachment of this session.",
    "",
    "The path may be a `kimi-file://` attachment reference. Its bytes come from the current session's storage, independently of the workspace environment. Next Read keeps the reference so pagination also works after a fork. For a binary attachment, the error includes a server-local path when available; a converter must be able to access that filesystem. ReadMediaFile accepts the same reference for images and videos.",
    "",
    "If the user provides a concrete file path to a text file, call Read directly. Do not `Glob`, `ls`, or otherwise pre-check known text file paths; missing or invalid file paths return errors you can handle.",
    "",
    "When you need several files, prefer to read them in parallel: emit multiple `Read` calls in a single response instead of reading one file per turn.",
    "",
    "- Output is `<line-number>\\t<content>` per line. A `<system>` status block may follow; it is not part of the file.",
    "- Results are bounded by `max_chars`: ${DEFAULT_MAX_CHARS} by default, up to ${MAX_CHARS}.",
    "- If the status block reports an incomplete range, continue with its `Next Read` arguments exactly. Do not answer from a partial page when the task requires the remaining content.",
    "- After a successful `Edit`/`Write`, do not re-read solely to prove the write landed.",
  ].join("\n") + "\n";

const READ_DESCRIPTION = renderPrompt(READ_DESCRIPTION_TEMPLATE, {
  DEFAULT_MAX_CHARS,
  MAX_CHARS: DEFAULT_MAX_CHARS_LIMIT,
});

const PositiveLineOffsetSchema = z.number().int().min(1);
const TailLineOffsetSchema = z.number().int().negative();

export const readParameters = z.object({
  path: z
    .string()
    .describe(
      "Path to a text file or a kimi-file:// attachment reference in the current session. Relative filesystem paths resolve against the working directory; a path outside the working directory must be absolute. Directories are not supported; use `ls` via Bash for a known directory, or Glob for pattern search.",
    ),
  line_offset: z
    .union([PositiveLineOffsetSchema, TailLineOffsetSchema])
    .optional()
    .describe(
      "The line number to start reading from. Omit to start at line 1. Negative values read from the end of the file (for example, -100 reads the last 100 lines).",
    ),
  column_offset: z.number().int().nonnegative().optional().describe(
    "Zero-based character offset within the first line of a forward read, excluding its line-number prefix. Uses JavaScript string length in the displayed text. Copy continuation arguments from the previous result to resume a long line.",
  ),
  n_lines: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      "The number of lines to read. Omit to read toward the end of the file. Results are bounded by max_chars, with continuation arguments when the requested range is incomplete.",
    ),
  max_chars: z.number().int().positive().optional().describe(
    "Maximum characters in the returned text, including line numbers and status. Omit for the configured default; requests above the configured maximum are capped.",
  ),
});

/** Shared file-type detection for Read and ReadMediaFile, matching Kimi's agent/media/file-type.ts. */
interface FileType {
  readonly kind: "text" | "image" | "video" | "unknown";
  readonly mimeType: string;
}

type DetectFileTypeMode = "text" | "media";

const TEXT_MIME_BY_SUFFIX: Readonly<Record<string, string>> = Object.freeze({
  ".svg": "image/svg+xml",
});

const IMAGE_MIME_BY_SUFFIX: Readonly<Record<string, string>> = Object.freeze({
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".avif": "image/avif",
  ".svgz": "image/svg+xml",
});

const VIDEO_MIME_BY_SUFFIX: Readonly<Record<string, string>> = Object.freeze({
  ".mp4": "video/mp4",
  ".mpg": "video/mpeg",
  ".mpeg": "video/mpeg",
  ".mkv": "video/x-matroska",
  ".avi": "video/x-msvideo",
  ".mov": "video/quicktime",
  ".ogv": "video/ogg",
  ".wmv": "video/x-ms-wmv",
  ".webm": "video/webm",
  ".m4v": "video/x-m4v",
  ".flv": "video/x-flv",
  ".3gp": "video/3gpp",
  ".3g2": "video/3gpp2",
});

const NON_TEXT_SUFFIXES: ReadonlySet<string> = new Set<string>([
  ".icns",
  ".psd",
  ".ai",
  ".eps",
  ".pdf",
  ".doc",
  ".docx",
  ".dot",
  ".dotx",
  ".rtf",
  ".odt",
  ".xls",
  ".xlsx",
  ".xlsm",
  ".xlt",
  ".xltx",
  ".xltm",
  ".ods",
  ".ppt",
  ".pptx",
  ".pptm",
  ".pps",
  ".ppsx",
  ".odp",
  ".pages",
  ".numbers",
  ".key",
  ".zip",
  ".rar",
  ".7z",
  ".tar",
  ".gz",
  ".tgz",
  ".bz2",
  ".xz",
  ".zst",
  ".lz",
  ".lz4",
  ".br",
  ".cab",
  ".ar",
  ".deb",
  ".rpm",
  ".mp3",
  ".wav",
  ".flac",
  ".ogg",
  ".oga",
  ".opus",
  ".aac",
  ".m4a",
  ".wma",
  ".ttf",
  ".otf",
  ".woff",
  ".woff2",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".bin",
  ".apk",
  ".ipa",
  ".jar",
  ".class",
  ".pyc",
  ".pyo",
  ".wasm",
  ".dmg",
  ".iso",
  ".img",
  ".sqlite",
  ".sqlite3",
  ".db",
  ".db3",
]);

const ASF_HEADER = Buffer.from([
  0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11, 0xa6, 0xd9, 0x00, 0xaa, 0x00, 0x62, 0xce, 0x6c,
]);

const FTYP_IMAGE_BRANDS: Readonly<Record<string, string>> = Object.freeze({
  avif: "image/avif",
  avis: "image/avif",
  heic: "image/heic",
  heif: "image/heif",
  heix: "image/heif",
  hevc: "image/heic",
  mif1: "image/heif",
  msf1: "image/heif",
});

const FTYP_VIDEO_BRANDS: Readonly<Record<string, string>> = Object.freeze({
  isom: "video/mp4",
  iso2: "video/mp4",
  iso5: "video/mp4",
  mp41: "video/mp4",
  mp42: "video/mp4",
  avc1: "video/mp4",
  mp4v: "video/mp4",
  m4v: "video/x-m4v",
  qt: "video/quicktime",
  "3gp4": "video/3gpp",
  "3gp5": "video/3gpp",
  "3gp6": "video/3gpp",
  "3gp7": "video/3gpp",
  "3g2": "video/3gpp2",
});

function startsWithBytes(buf: Buffer, prefix: Buffer | readonly number[]): boolean {
  const needle = Buffer.isBuffer(prefix) ? prefix : Buffer.from(prefix);
  if (buf.length < needle.length) return false;
  for (let i = 0; i < needle.length; i += 1) {
    if (buf[i] !== needle[i]) return false;
  }
  return true;
}

function sniffFtypBrand(header: Buffer): string | null {
  if (header.length < 12) return null;
  if (header.subarray(4, 8).toString("latin1") !== "ftyp") return null;
  const raw = header.subarray(8, 12).toString("latin1").toLowerCase();
  return raw.replaceAll(/[\s\u0000]+$/g, "").trim();
}

function sniffMediaFromMagic(data: Buffer | Uint8Array): FileType | null {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const header = buf.length > MEDIA_SNIFF_BYTES ? buf.subarray(0, MEDIA_SNIFF_BYTES) : buf;

  if (startsWithBytes(header, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { kind: "image", mimeType: "image/png" };
  }
  if (startsWithBytes(header, [0xff, 0xd8, 0xff])) {
    return { kind: "image", mimeType: "image/jpeg" };
  }
  if (startsWithBytes(header, Buffer.from("GIF87a")) || startsWithBytes(header, Buffer.from("GIF89a"))) {
    return { kind: "image", mimeType: "image/gif" };
  }
  if (startsWithBytes(header, Buffer.from("BM"))) {
    return { kind: "image", mimeType: "image/bmp" };
  }
  if (
    startsWithBytes(header, [0x49, 0x49, 0x2a, 0x00]) ||
    startsWithBytes(header, [0x4d, 0x4d, 0x00, 0x2a])
  ) {
    return { kind: "image", mimeType: "image/tiff" };
  }
  if (startsWithBytes(header, [0x00, 0x00, 0x01, 0x00])) {
    return { kind: "image", mimeType: "image/x-icon" };
  }
  if (startsWithBytes(header, Buffer.from("RIFF")) && header.length >= 12) {
    const chunk = header.subarray(8, 12).toString("latin1");
    if (chunk === "WEBP") return { kind: "image", mimeType: "image/webp" };
    if (chunk === "AVI ") return { kind: "video", mimeType: "video/x-msvideo" };
  }
  if (startsWithBytes(header, Buffer.from("FLV"))) {
    return { kind: "video", mimeType: "video/x-flv" };
  }
  if (startsWithBytes(header, ASF_HEADER)) {
    return { kind: "video", mimeType: "video/x-ms-wmv" };
  }
  if (startsWithBytes(header, [0x1a, 0x45, 0xdf, 0xa3])) {
    const lowered = header.toString("latin1").toLowerCase();
    if (lowered.includes("webm")) return { kind: "video", mimeType: "video/webm" };
    if (lowered.includes("matroska")) return { kind: "video", mimeType: "video/x-matroska" };
  }
  const brand = sniffFtypBrand(header);
  if (brand !== null && brand !== "") {
    if (brand in FTYP_IMAGE_BRANDS) return { kind: "image", mimeType: FTYP_IMAGE_BRANDS[brand]! };
    if (brand in FTYP_VIDEO_BRANDS) return { kind: "video", mimeType: FTYP_VIDEO_BRANDS[brand]! };
  }
  return null;
}

function getSuffix(path: string): string {
  const idx = path.lastIndexOf(".");
  if (idx === -1) return "";
  const lastSep = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  if (idx <= lastSep + 1) return "";
  return path.slice(idx).toLowerCase();
}

export function detectFileType(
  path: string,
  header?: Buffer | Uint8Array,
  mode: DetectFileTypeMode = "text",
): FileType {
  const suffix = getSuffix(path);
  let mediaHint: FileType | null = null;
  if (suffix in TEXT_MIME_BY_SUFFIX) {
    mediaHint = { kind: "text", mimeType: TEXT_MIME_BY_SUFFIX[suffix]! };
  } else if (suffix in IMAGE_MIME_BY_SUFFIX) {
    mediaHint = { kind: "image", mimeType: IMAGE_MIME_BY_SUFFIX[suffix]! };
  } else if (suffix in VIDEO_MIME_BY_SUFFIX) {
    mediaHint = { kind: "video", mimeType: VIDEO_MIME_BY_SUFFIX[suffix]! };
  }

  if (header !== undefined) {
    const buf = Buffer.isBuffer(header) ? header : Buffer.from(header);
    const sniffed = sniffMediaFromMagic(buf);
    if (sniffed) {
      if (mode === "media") return sniffed;
      if (mediaHint) {
        if (sniffed.kind !== mediaHint.kind) return { kind: "unknown", mimeType: "" };
        return mediaHint;
      }
      return sniffed;
    }
    if (mediaHint?.kind === "image") return { kind: "unknown", mimeType: "" };
    if (mode === "media" && mediaHint?.kind === "video") return mediaHint;
    if (buf.includes(0x00)) return { kind: "unknown", mimeType: "" };
  }

  if (mediaHint) return mediaHint;
  if (NON_TEXT_SUFFIXES.has(suffix)) return { kind: "unknown", mimeType: "" };
  return { kind: "text", mimeType: "text/plain" };
}

const FS_ERROR_REASONS: Readonly<Record<string, string>> = Object.freeze({
  ENOENT: "path does not exist",
  EISDIR: "path is a directory",
  ENOTDIR: "a path component is not a directory",
  EEXIST: "path already exists",
  EACCES: "permission denied",
  EPERM: "permission denied",
  ENOTEMPTY: "directory is not empty",
});

function readErrno(error: unknown): string | undefined {
  if (error === null || typeof error !== "object" || !("code" in error)) return undefined;
  const code = (error as { code: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function isFsNotFoundError(error: unknown): boolean {
  const code = readErrno(error);
  return code === "ENOENT" || code === "ENOTDIR";
}

export function fsErrorMessage(error: unknown): string {
  const code = readErrno(error);
  return `read failed: ${code === undefined ? "unrecognized filesystem error" : (FS_ERROR_REASONS[code] ?? "unrecognized filesystem error")}`;
}

type UtfTextEncoding = "utf-8" | "utf-16le" | "utf-16be";

const ENCODING_DETECTION_SAMPLE_BYTES = 512;
const MIN_ZERO_BYTES_FOR_UTF16 = 2;

function detectTextEncoding(sample: Uint8Array): UtfTextEncoding {
  if (sample.length >= 2) {
    const b0 = sample[0]!;
    const b1 = sample[1]!;
    if (b0 === 0xfe && b1 === 0xff) return "utf-16be";
    if (b0 === 0xff && b1 === 0xfe) return "utf-16le";
    if (sample.length >= 3 && b0 === 0xef && b1 === 0xbb && sample[2] === 0xbf) return "utf-8";
  }

  let zerosAtOdd = 0;
  let zerosAtEven = 0;
  const limit = Math.min(sample.length, ENCODING_DETECTION_SAMPLE_BYTES);
  for (let i = 0; i < limit; i += 1) {
    if (sample[i] !== 0) continue;
    if (i % 2 === 1) zerosAtOdd += 1;
    else zerosAtEven += 1;
  }

  if (zerosAtOdd === 0 && zerosAtEven === 0) return "utf-8";
  if (zerosAtEven === 0 && zerosAtOdd >= MIN_ZERO_BYTES_FOR_UTF16) return "utf-16le";
  if (zerosAtOdd === 0 && zerosAtEven >= MIN_ZERO_BYTES_FOR_UTF16) return "utf-16be";
  return "utf-8";
}

function isTextDecodeError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { code?: unknown }).code;
  if (code === "ERR_ENCODING_INVALID_ENCODED_DATA") return true;
  if (!(error instanceof Error)) return false;
  return /encoded data was not valid|invalid.*encoding|invalid.*utf-?8/i.test(error.message);
}

function encodingDisplayName(encoding: UtfTextEncoding): string {
  switch (encoding) {
    case "utf-16le":
      return "UTF-16 LE";
    case "utf-16be":
      return "UTF-16 BE";
    default:
      return "UTF-8";
  }
}

function notReadableFileOutput(path: string): string {
  return `"${path}" is not readable as UTF-8 text. Only text files can be read.`;
}

function notUtf8DecodableFileOutput(path: string): string {
  return `"${path}" is not valid UTF-8 or UTF-16 text. Only UTF-8 and UTF-16 text files can be read; for other encodings (e.g. GBK), convert the file to UTF-8 first (e.g. with \`iconv\`).`;
}

interface LineEndingFlags {
  hasCrLf: boolean;
  hasLf: boolean;
  hasLoneCr: boolean;
}

type LineEndingStyle = "lf" | "crlf" | "mixed";

interface ReadLineEntry {
  readonly lineNo: number;
  readonly rawContent: string;
}

interface ReadTailEntry extends ReadLineEntry {
  readonly minChars: number;
}

interface ReadRequest {
  readonly args: z.infer<typeof readParameters>;
  readonly maxChars: number;
  readonly tokenLimit: number;
  readonly maxCharsLimit: number;
  readonly detectedEncoding?: UtfTextEncoding;
  readonly lossyDecoding: boolean;
}

interface ReadPage {
  readonly request: ReadRequest;
  readonly renderedLines: readonly string[];
  readonly startLine: number;
  readonly rangeStart: number;
  readonly rangeEnd: number;
  readonly totalLines: number;
  readonly fromTail: boolean;
  readonly lineEndingStyle: LineEndingStyle;
}

interface TokenCharCounts {
  readonly ascii: number;
  readonly nonAscii: number;
}

function countTokenChars(text: string): TokenCharCounts {
  let ascii = 0;
  let nonAscii = 0;
  for (const char of text) {
    if (char.codePointAt(0)! <= 127) ascii += 1;
    else nonAscii += 1;
  }
  return { ascii, nonAscii };
}

function tokensForCharCounts(counts: TokenCharCounts): number {
  return Math.ceil(counts.ascii / 4) + counts.nonAscii;
}

function cutForTokens(text: string, end: number, overflow: number): number {
  let index = end;
  let removed = 0;
  while (index > 0 && removed < overflow) {
    const code = text.codePointAt(index - 1)!;
    index -= code >= 0xdc00 && code <= 0xdfff && index > 1 ? 2 : 1;
    removed += code <= 127 ? 0.25 : 1;
  }
  return index;
}

function splitsSurrogatePair(text: string, offset: number): boolean {
  const previous = text.charCodeAt(offset - 1);
  const next = text.charCodeAt(offset);
  return previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
}

function stripTrailingLf(line: string): string {
  return line.endsWith("\n") ? line.slice(0, -1) : line;
}

function splitLinesKeepingTerminator(text: string): string[] {
  if (text.length === 0) return [];
  const lines: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.codePointAt(i) === 0x0a) {
      lines.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < text.length) lines.push(text.slice(start));
  return lines;
}

function containsNulByte(text: string): boolean {
  return text.includes("\u0000");
}

function updateLineEndingFlags(flags: LineEndingFlags, text: string): void {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.codePointAt(i);
    if (code === 13) {
      if (text.codePointAt(i + 1) === 10) {
        flags.hasCrLf = true;
        i += 1;
      } else {
        flags.hasLoneCr = true;
      }
    } else if (code === 10) {
      flags.hasLf = true;
    }
  }
}

function lineEndingStyleFromFlags(flags: LineEndingFlags): LineEndingStyle {
  if (flags.hasLoneCr || (flags.hasCrLf && flags.hasLf)) return "mixed";
  if (flags.hasCrLf) return "crlf";
  return "lf";
}

function makeCarriageReturnsVisible(text: string): string {
  return text.replaceAll("\r", "\\r");
}

function renderLine(entry: ReadLineEntry, lineEndingStyle: LineEndingStyle): string {
  const modelContent =
    lineEndingStyle === "crlf" && entry.rawContent.endsWith("\r")
      ? entry.rawContent.slice(0, -1)
      : entry.rawContent;
  const renderedContent =
    lineEndingStyle === "mixed" ? makeCarriageReturnsVisible(modelContent) : modelContent;
  return `${String(entry.lineNo)}\t${renderedContent}`;
}

function renderOutput(body: string, note: string | undefined): string {
  if (note === undefined) return body;
  return `${body === "" ? TOOL_EMPTY_STATUS : body}\n${note}`;
}

function rangeTooLarge(
  page: ReadPage,
  lineCounts: readonly TokenCharCounts[],
  tokenLimit: number,
): string {
  const indexes = page.renderedLines.map((_, index) => index);
  if (page.fromTail) indexes.reverse();
  let ascii = 0;
  let nonAscii = 0;
  let fit = 0;
  for (const index of indexes) {
    const counts = lineCounts[index]!;
    ascii += counts.ascii + (fit > 0 ? 1 : 0);
    nonAscii += counts.nonAscii;
    if (tokensForCharCounts({ ascii, nonAscii }) > tokenLimit - RANGE_STATUS_TOKENS) break;
    fit += 1;
  }
  const lines = Math.max(1, fit);
  const suggestion = {
    path: page.request.args.path,
    line_offset: page.fromTail ? page.rangeEnd - lines + 1 : page.rangeStart,
    n_lines: lines,
  };
  return `Lines ${String(page.rangeStart)}-${String(page.rangeEnd)} are more than one Read can return (about ${String(tokenLimit)} estimated tokens). Read at most ${String(lines)} lines at a time, for example ${JSON.stringify(suggestion)}, or find the section with Grep.`;
}

function finishPage(page: ReadPage): string {
  const { args, maxChars, tokenLimit, maxCharsLimit, detectedEncoding, lossyDecoding } =
    page.request;
  let first = 0;
  let end = page.renderedLines.length;
  let contentChars = page.renderedLines.reduce((sum, line) => sum + line.length + 1, -1);
  const lineCounts = page.renderedLines.map(countTokenChars);
  let contentAscii = lineCounts.reduce((sum, counts) => sum + counts.ascii, 0);
  let contentNonAscii = lineCounts.reduce((sum, counts) => sum + counts.nonAscii, 0);
  const firstColumn = page.fromTail ? 0 : (args.column_offset ?? 0);
  const firstPrefix = `${String(page.startLine)}\t`;
  const firstText = page.renderedLines[0]?.slice(firstPrefix.length) ?? "";
  let fragmentEnd: number | undefined;

  for (;;) {
    const count = end - first;
    const startLine = page.startLine + first;
    const endLine = page.startLine + end - 1;
    const lineIncomplete = fragmentEnd !== undefined;
    const complete =
      page.rangeStart > page.rangeEnd ||
      (count > 0 && startLine === page.rangeStart && endLine === page.rangeEnd && !lineIncomplete);
    const summary = [
      count > 0
        ? `${String(count)} ${count === 1 ? "line" : "lines"} read from file starting from line ${String(startLine)}.`
        : "No lines read from file.",
      `Total lines in file: ${String(page.totalLines)}.`,
      complete ? "Requested range complete." : "Character limit reached.",
      `Effective max_chars: ${String(maxChars)}.`,
    ];
    if (
      !lineIncomplete &&
      ((count > 0 && endLine === page.totalLines) || page.rangeStart > page.totalLines)
    ) {
      summary.push("End of file reached.");
    }
    const notices: string[] = [];
    if (count > 0 && !page.fromTail && (firstColumn > 0 || fragmentEnd !== undefined)) {
      notices.push(
        `Line ${String(startLine)} fragment: columns [${String(firstColumn)}, ${String(firstColumn + (fragmentEnd ?? firstText.length))}) of ${String(firstColumn + firstText.length)}. ${lineIncomplete ? "Line continues." : "Line complete."}`,
      );
    }
    if (args.max_chars !== undefined && args.max_chars > maxCharsLimit) {
      notices.push(
        `Requested max_chars=${String(args.max_chars)} was capped at the configured maximum ${String(maxCharsLimit)}.`,
      );
    }
    if (!complete && (count > 0 || page.fromTail)) {
      const nextStart = page.fromTail ? page.rangeStart : lineIncomplete ? startLine : endLine + 1;
      const nextEnd = page.fromTail && count > 0 ? startLine - 1 : page.rangeEnd;
      const next = {
        path: args.path,
        line_offset: nextStart,
        column_offset: fragmentEnd !== undefined ? firstColumn + fragmentEnd : undefined,
        n_lines: page.fromTail || args.n_lines !== undefined ? nextEnd - nextStart + 1 : undefined,
        max_chars: maxChars,
      };
      notices.push(`Next Read: ${JSON.stringify(next)}`);
      if (count > 0) {
        notices.push(
          "If the answer may be further on, continue with Next Read or find the section with Grep instead of answering from this page alone.",
        );
      }
    }
    if (page.lineEndingStyle === "mixed") {
      notices.push(
        "Mixed or lone carriage-return line endings are shown as \\r. Use exact \\r\\n or \\r escapes in Edit.old_string for those lines.",
      );
    }
    if (detectedEncoding !== undefined) {
      notices.push(
        `Detected file encoding: ${encodingDisplayName(detectedEncoding)}; content transcoded to UTF-8 for display. Edit and Write expect UTF-8 — convert the file's encoding first (e.g. \`iconv\` via Bash).`,
      );
    }
    if (lossyDecoding) {
      notices.push(
        "Lossy UTF-16 decoding: malformed sequences were replaced with U+FFFD. The decoded text may differ from the original file.",
      );
    }
    const wholeFile =
      complete && count > 0 && firstColumn === 0 && startLine === 1 && endLine === page.totalLines;
    const note =
      wholeFile && notices.length === 0
        ? undefined
        : `<system>${[...summary, ...notices].join(" ")}</system>`;
    const renderedChars =
      count === 0
        ? TOOL_EMPTY_STATUS.length + (note === undefined ? 0 : 1 + note.length)
        : contentChars + (note === undefined ? 0 : 1 + note.length);
    const noteCounts = note === undefined ? undefined : countTokenChars(note);
    const overTokens =
      count === 0
        ? 0
        : tokensForCharCounts({
            ascii: contentAscii + count - 1 + (noteCounts === undefined ? 0 : 1 + noteCounts.ascii),
            nonAscii: contentNonAscii + (noteCounts?.nonAscii ?? 0),
          }) - tokenLimit;
    if (
      renderedChars <= maxChars &&
      overTokens > 0 &&
      count > 1 &&
      firstColumn === 0 &&
      (args.n_lines !== undefined || page.fromTail)
    ) {
      throw new Error(rangeTooLarge(page, lineCounts, tokenLimit));
    }
    if (renderedChars <= maxChars && overTokens <= 0 && (complete || count > 0)) {
      const body =
        fragmentEnd !== undefined
          ? firstPrefix + firstText.slice(0, fragmentEnd)
          : page.renderedLines.slice(first, end).join("\n");
      return renderOutput(body, note);
    }
    if (count === 1 && !page.fromTail) {
      const previousEnd = fragmentEnd ?? firstText.length;
      fragmentEnd = Math.min(previousEnd - 1, previousEnd - (renderedChars - maxChars));
      if (overTokens > 0) {
        fragmentEnd = Math.min(fragmentEnd, cutForTokens(firstText, previousEnd, overTokens));
      }
      if (splitsSurrogatePair(firstText, fragmentEnd)) fragmentEnd -= 1;
      if (fragmentEnd <= 0) {
        throw new Error(
          `max_chars=${String(maxChars)} is too small for file text and the Read status. Increase max_chars.`,
        );
      }
      contentChars = firstPrefix.length + fragmentEnd;
      ({ ascii: contentAscii, nonAscii: contentNonAscii } = countTokenChars(
        firstPrefix + firstText.slice(0, fragmentEnd),
      ));
      continue;
    }
    if (count === 0) {
      if (!complete) {
        const recovery = "No complete line fits. Continue with the forward Next Read.";
        const recoveryText = `${TOOL_ERROR_STATUS}\n${recovery}${note === undefined ? "" : `\n${note}`}`;
        if (recoveryText.length <= maxChars) {
          throw new Error(`${recovery}${note === undefined ? "" : `\n${note}`}`);
        }
      }
      throw new Error(
        `max_chars=${String(maxChars)} is too small for the Read status. Increase max_chars.`,
      );
    }
    let remainingTokens = renderedChars <= maxChars && overTokens > 0 ? overTokens : 0;
    do {
      const dropped = page.fromTail ? first++ : --end;
      const counts = lineCounts[dropped]!;
      contentChars -= page.renderedLines[dropped]!.length + 1;
      contentAscii -= counts.ascii;
      contentNonAscii -= counts.nonAscii;
      remainingTokens -= counts.nonAscii + (counts.ascii + 1) / 4;
    } while (remainingTokens > 0 && end - first > (page.fromTail ? 0 : 1));
  }
}

function readForward(lines: readonly string[], request: ReadRequest): string {
  const { args, maxChars } = request;
  const lineOffset = args.line_offset ?? 1;
  const columnOffset = args.column_offset ?? 0;
  const requestedLines = args.n_lines ?? Infinity;
  const selectedEntries: ReadLineEntry[] = [];
  const flags: LineEndingFlags = { hasCrLf: false, hasLf: false, hasLoneCr: false };
  let currentLineNo = 0;
  let collectionClosed = false;
  let minimumChars = 0;

  for (const rawLine of lines) {
    currentLineNo += 1;
    updateLineEndingFlags(flags, rawLine);
    if (collectionClosed) continue;
    if (currentLineNo < lineOffset) continue;
    if (selectedEntries.length >= requestedLines) {
      collectionClosed = true;
      continue;
    }
    const rawContent = stripTrailingLf(rawLine);
    const lineChars =
      String(currentLineNo).length +
      1 +
      Math.max(
        0,
        rawContent.length -
          (rawContent.endsWith("\r") ? 1 : 0) -
          (currentLineNo === lineOffset ? columnOffset : 0),
      ) +
      (selectedEntries.length === 0 ? 0 : 1);
    if (minimumChars + lineChars > maxChars && selectedEntries.length > 0) {
      collectionClosed = true;
      continue;
    }
    selectedEntries.push({ lineNo: currentLineNo, rawContent });
    minimumChars += lineChars;
    if (selectedEntries.length >= requestedLines || minimumChars >= maxChars) {
      collectionClosed = true;
    }
  }

  const lineEndingStyle = lineEndingStyleFromFlags(flags);
  const renderedLines = selectedEntries.map((entry) => renderLine(entry, lineEndingStyle));
  const firstLine = renderedLines[0];
  if (columnOffset > 0) {
    const prefix = `${String(lineOffset)}\t`;
    const text = firstLine?.slice(prefix.length);
    if (text === undefined || columnOffset > text.length) {
      throw new Error(
        `column_offset=${String(columnOffset)} is past the end of the starting line ${String(lineOffset)}. Read the line from column 0 to inspect its current contents.`,
      );
    }
    if (splitsSurrogatePair(text, columnOffset)) {
      throw new Error(
        `column_offset=${String(columnOffset)} splits a Unicode character in line ${String(lineOffset)}. Use a character boundary or the Next Read arguments.`,
      );
    }
    renderedLines[0] = prefix + text.slice(columnOffset);
  }
  return finishPage({
    request,
    renderedLines,
    startLine: lineOffset,
    rangeStart: lineOffset,
    rangeEnd: Math.min(currentLineNo, lineOffset + requestedLines - 1),
    totalLines: currentLineNo,
    fromTail: false,
    lineEndingStyle,
  });
}

function readTail(lines: readonly string[], request: ReadRequest): string {
  const { args, maxChars } = request;
  const lineOffset = args.line_offset ?? 1;
  const requestedLines = args.n_lines ?? Infinity;
  const tailCount = -lineOffset;
  const totalLines = lines.length;
  const rangeStart = Math.max(1, totalLines + lineOffset + 1);
  const rangeEnd = Math.min(totalLines, rangeStart + requestedLines - 1);
  let entries: (ReadTailEntry | undefined)[] = [];
  let first = 0;
  let chars = 0;
  const retainLine = (rawLine: string, lineNo: number): void => {
    const rawContent = stripTrailingLf(rawLine);
    const minChars = String(lineNo).length + 2 + rawContent.length - (rawContent.endsWith("\r") ? 1 : 0);
    entries.push({ lineNo, rawContent, minChars });
    chars += minChars;
    while (first < entries.length && (chars - 1 > maxChars || entries.length - first > tailCount)) {
      chars -= entries[first]!.minChars;
      entries[first++] = undefined;
    }
    if (first > 1024 && first >= entries.length / 2) {
      entries = entries.slice(first);
      first = 0;
    }
  };
  const flags: LineEndingFlags = { hasCrLf: false, hasLf: false, hasLoneCr: false };
  for (let i = 0; i < totalLines; i += 1) {
    const rawLine = lines[i]!;
    updateLineEndingFlags(flags, rawLine);
    const lineNo = i + 1;
    if (lineNo >= rangeStart && lineNo <= rangeEnd) retainLine(rawLine, lineNo);
  }

  const lineEndingStyle = lineEndingStyleFromFlags(flags);
  const selected = entries.slice(first).map((entry) => renderLine(entry!, lineEndingStyle));
  return finishPage({
    request,
    renderedLines: selected,
    startLine: rangeEnd - selected.length + 1,
    rangeStart,
    rangeEnd,
    totalLines,
    fromTail: true,
    lineEndingStyle,
  });
}

async function readHead(fs: FsService, target: OsFsPath, signal?: AbortSignal): Promise<Buffer> {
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
}

async function readBytes(fs: FsService, target: OsFsPath, signal?: AbortSignal): Promise<Buffer> {
  try {
    return Buffer.from((await fs.read(target, undefined, signal)).bytes);
  } catch (error) {
    throw new Error(fsErrorMessage(error));
  }
}

function decodeUtf8Lines(bytes: Buffer, path: string): readonly string[] {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    if (isTextDecodeError(error)) throw new Error(notUtf8DecodableFileOutput(path));
    throw error;
  }
  const lines = splitLinesKeepingTerminator(text);
  if (lines.some(containsNulByte)) throw new Error(notReadableFileOutput(path));
  return lines;
}

export const useReadTool = defineSetup(() => {
  const { fs, resolvePath } = useKimiFsTarget();
  const toolCall = inject(ToolCallService);
  toolCall.useTool(
    kimiTool({
      name: "Read",
      description: READ_DESCRIPTION,
      parameters: readParameters,
      async execute(args, ctx) {
        const abortSignal = ctx.abortSignal;
        if (args.column_offset !== undefined && (args.line_offset ?? 1) < 0) {
          throw new Error(
            "column_offset is only supported for forward reads. Use a positive line_offset or the forward Next Read arguments.",
          );
        }
        const target = resolvePath(args.path, "read");
        if (isSensitiveFile(target.path)) {
          throw new Error(
            `"${args.path}" matches a sensitive-file pattern (env / credential / SSH key). Access is blocked to protect secrets.`,
          );
        }

        let info: FsStat;
        try {
          info = await fs.stat(target, abortSignal);
        } catch (error) {
          if (
            isFsNotFoundError(error) ||
            (error instanceof FsError && error.reason instanceof FsNotFoundError)
          ) {
            throw new Error(`"${args.path}" does not exist.`);
          }
          throw new Error(fsErrorMessage(error));
        }
        if (info.type !== "file") throw new Error(`"${args.path}" is not a file.`);

        let header: Buffer;
        try {
          header = await readHead(fs, target, abortSignal);
        } catch (error) {
          throw new Error(fsErrorMessage(error));
        }

        const fileType = detectFileType(target.path, header);
        if (fileType.kind === "image" || fileType.kind === "video") {
          const kind = fileType.kind;
          const article = kind === "image" ? "an" : "a";
          const mediaToolAvailable = toolCall.tools.some(
            (tool) => tool.name === READ_MEDIA_FILE_TOOL_NAME,
          );
          throw new Error(
            mediaToolAvailable
              ? `"${args.path}" is ${article} ${kind} file. Only text files can be read; use ReadMediaFile for image and video files.`
              : `"${args.path}" is ${article} ${kind} file. Only text files can be read.`,
          );
        }

        const encoding = detectTextEncoding(header);
        let lines: readonly string[];
        let detectedEncoding: UtfTextEncoding | undefined;
        let lossyDecoding = false;
        if (encoding !== "utf-8") {
          if (info.size > TRANSCODE_MAX_BYTES) {
            throw new Error(
              `"${args.path}" is ${encodingDisplayName(encoding)} text but too large to transcode (${String(info.size)} bytes > ${String(TRANSCODE_MAX_BYTES)}). Convert it to UTF-8 first (e.g. with \`iconv\`).`,
            );
          }
          const bytes = await readBytes(fs, target, abortSignal);
          let decoded: string;
          try {
            decoded = new TextDecoder(encoding, { fatal: true }).decode(bytes);
          } catch (error) {
            if (!isTextDecodeError(error)) throw error;
            decoded = new TextDecoder(encoding, { fatal: false }).decode(bytes);
            lossyDecoding = true;
          }
          detectedEncoding = encoding;
          lines = splitLinesKeepingTerminator(decoded);
          if (lines.some(containsNulByte)) throw new Error(notReadableFileOutput(args.path));
        } else if (fileType.kind === "unknown") {
          throw new Error(notReadableFileOutput(args.path));
        } else {
          lines = decodeUtf8Lines(await readBytes(fs, target, abortSignal), args.path);
        }

        const request: ReadRequest = {
          args,
          maxChars: Math.min(args.max_chars ?? DEFAULT_MAX_CHARS, DEFAULT_MAX_CHARS_LIMIT),
          tokenLimit: Math.ceil(DEFAULT_MAX_CHARS_LIMIT / 4),
          maxCharsLimit: DEFAULT_MAX_CHARS_LIMIT,
          detectedEncoding,
          lossyDecoding,
        };
        const lineOffset = args.line_offset ?? 1;
        const text = lineOffset >= 0 ? readForward(lines, request) : readTail(lines, request);
        return ToolResultMessage.create({
          toolCallId: ctx.callId,
          toolName: ctx.toolName,
          content: [TextBlock.create({ text })],
        });
      },
    }));
});

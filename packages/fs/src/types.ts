import { z } from "zod";
import type { FsPath } from "./path.ts";

export {
  compileExcludeRules,
  excludeCacheKey,
  isRelativePathExcluded,
  normalizeExcludePatterns,
  type CompiledExcludeRule,
} from "./exclude.ts";
export {
  detectOsPathPlatform,
  formatParsedOsPath,
  InvalidOsPathError,
  isRootOsPathString,
  normalizeAutoOsPathString,
  normalizeOsPathString,
  parseAndNormalizeOsPath,
  toAsciiLowerCase,
  type ParsedOsPath,
} from "./path-lexical.ts";

export const BytesSchema: z.ZodType<Uint8Array> = z.custom<Uint8Array>(
  (val): val is Uint8Array => val instanceof Uint8Array,
  { message: "Expected Uint8Array" },
);

export const FsEntryTypeSchema = z.enum(["file", "directory", "symlink", "other"]);
export type FsEntryType = z.infer<typeof FsEntryTypeSchema>;

export const FsStatSchema = z.object({
  type: FsEntryTypeSchema,
  size: z.number(),
  mtimeMs: z.number(),
  version: z.string().optional(),
  writable: z.boolean().optional(),
});

export type FsStat = Readonly<z.infer<typeof FsStatSchema>>;

export const FsReadResultSchema = z.object({
  bytes: BytesSchema,
  size: z.number(),
  mtimeMs: z.number(),
  version: z.string().optional(),
  tooLarge: z.boolean(),
});

export type FsReadResult = Readonly<z.infer<typeof FsReadResultSchema>>;

export const FsWriteResultSchema = z.object({
  size: z.number(),
  mtimeMs: z.number(),
  version: z.string().optional(),
});

export type FsWriteResult = Readonly<z.infer<typeof FsWriteResultSchema>>;

export const FsCapabilitiesSchema = z.object({
  read: z.boolean(),
  write: z.boolean(),
  watch: z.boolean(),
  listDir: z.boolean(),
});

export interface FsCapabilities {
  readonly read: boolean;
  readonly write: boolean;
  readonly watch: boolean;
  readonly listDir: boolean;
}

export interface FsReadOptions {
  readonly maxBytes?: number;
}

export interface FsWriteOptions {
  readonly expectedVersion?: string;
  readonly create?: boolean;
  readonly overwrite?: boolean;
}

export interface FsDirEntry<P = FsPath> {
  readonly path: P;
  readonly name: string;
  readonly type: FsEntryType;
  readonly size?: number;
  readonly mtimeMs?: number;
}

export interface FsReadDirOptions {
  readonly maxEntries?: number;
}

export interface FsReadDirResult<P = FsPath> {
  readonly entries: readonly FsDirEntry<P>[];
  readonly truncated: boolean;
}

export interface FsWatchTarget<P = FsPath> {
  readonly path: P;
  readonly recursive: boolean;
  readonly exclude?: readonly string[];
}

export type FsWatchEvent<P = FsPath> =
  | {
      readonly type: "add" | "change" | "unlink" | "addDir" | "unlinkDir";
      readonly path: P;
      readonly version?: string;
    }
  | {
      readonly type: "reset" | "overflow";
      readonly path: P;
      readonly reason?: string;
    };

export interface FsGrepOptions {
  readonly pattern: string;
  readonly glob?: string;
  readonly type?: string;
  readonly ignoreCase?: boolean;
  readonly literal?: boolean;
  readonly multiline?: boolean;
  readonly includeIgnored?: boolean;
  readonly hidden?: boolean;
  readonly beforeContext?: number;
  readonly afterContext?: number;
  readonly maxMatches?: number;
}

export interface FsGrepMatch<P = FsPath> {
  readonly path: P;
  readonly relativePath: string;
  readonly lineNumber: number;
  readonly text: string;
  readonly isContext?: boolean;
  readonly isBinary?: boolean;
  readonly mtimeMs?: number;
}

export interface FsGrepResult<P = FsPath> {
  readonly matches: readonly FsGrepMatch<P>[];
  readonly truncated: boolean;
}

export interface FsGlobOptions {
  readonly pattern: string;
  readonly hidden?: boolean;
  readonly includeIgnored?: boolean;
  readonly maxResults?: number;
}

export interface FsGlobEntry<P = FsPath> {
  readonly path: P;
  readonly relativePath: string;
  readonly mtimeMs?: number;
}

export interface FsGlobResult<P = FsPath> {
  readonly entries: readonly FsGlobEntry<P>[];
  readonly truncated: boolean;
}

export interface FsOperations<P = FsPath> {
  stat(path: P, signal?: AbortSignal): Promise<FsStat>;
  read(path: P, options?: FsReadOptions, signal?: AbortSignal): Promise<FsReadResult>;
  write?(
    path: P,
    bytes: Uint8Array,
    options?: FsWriteOptions,
    signal?: AbortSignal,
  ): Promise<FsWriteResult>;
  readStream?(path: P, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>>;
  writeStream?(
    path: P,
    stream: ReadableStream<Uint8Array>,
    signal?: AbortSignal,
  ): Promise<FsWriteResult>;
  readDir?(path: P, options?: FsReadDirOptions, signal?: AbortSignal): Promise<FsReadDirResult<P>>;
  mkdir?(path: P, signal?: AbortSignal): Promise<void>;
  rename?(
    from: P,
    to: P,
    options?: { readonly expectedVersion?: string },
    signal?: AbortSignal,
  ): Promise<{ readonly path: P; readonly version?: string }>;
  delete?(path: P, options?: { readonly recursive?: boolean }, signal?: AbortSignal): Promise<boolean>;
  realpath?(path: P, signal?: AbortSignal): Promise<P>;
  watch?(targets: readonly FsWatchTarget<P>[], signal?: AbortSignal): AsyncIterable<FsWatchEvent<P>>;
  grep?(path: P, options: FsGrepOptions, signal?: AbortSignal): Promise<FsGrepResult<P>>;
  glob?(path: P, options: FsGlobOptions, signal?: AbortSignal): Promise<FsGlobResult<P>>;
}

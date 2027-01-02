import { readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { defineSetup, inject } from "@harness/di";
import { FsError, FsService, FsTooLargeError, OsFsPath, type FsPath } from "@harness/fs";
import { HarnessIdentityService } from "@harness/harness-identity";
import { ImageBlock, TextBlock } from "@harness/llm";
import { type PtcDeclaration, type PtcExecutionContext } from "@harness/ptc-namespaces";
import { usePtcNamespace } from "@harness/ptc-namespaces/setups";

const MAX_INSPECT_LINES = 2000;
const MAX_INSPECT_BYTES = 50 * 1024;
const MAX_READ_BINARY_BYTES = 20 * 1024 * 1024;

const FS_DECLARATIONS = readFileSync(
  new URL("./declarations/fs.d.ts", import.meta.url),
  "utf8",
).trim();

export const fsDeclaration: PtcDeclaration = {
  declarations: FS_DECLARATIONS,
};

function detectImageMime(bytes: Buffer): string | undefined {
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
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  if (bytes.length >= 6) {
    const hdr = bytes.subarray(0, 6).toString("ascii");
    if (hdr === "GIF87a" || hdr === "GIF89a") return "image/gif";
  }
  return undefined;
}

type PathResolver = (rawPath: string) => FsPath;

export function createOsPathResolver(root: OsFsPath): PathResolver {
  return (rawPath: string) => {
    const clean = rawPath.startsWith("@") ? rawPath.slice(1) : rawPath;
    const resolved = isAbsolute(clean) ? clean : resolve(root.path, clean);
    return OsFsPath.create({
      harnessId: root.harnessId,
      ...(root.executorId !== undefined ? { executorId: root.executorId } : {}),
      path: resolved,
    });
  };
}

export function createReadCapabilities(options: {
  readonly fs: FsService;
  readonly resolvePath: PathResolver;
  readonly ctx: PtcExecutionContext;
  readonly defaultLsRoot?: () => Promise<string[]>;
}) {
  const { fs, resolvePath, ctx, defaultLsRoot } = options;

  return {
    async inspectFile(path: string, opts?: { offset?: number; limit?: number }): Promise<void> {
      try {
        const target = resolvePath(path);
        const { bytes } = await fs.read(target, undefined, ctx.signal);
        const buf = Buffer.from(bytes);
        const imageMime = detectImageMime(buf);
        if (imageMime !== undefined) {
          ctx.log({
            type: "inspect",
            op: "inspectFile",
            blocks: [
              TextBlock.create({ text: path }),
              ImageBlock.create({
                mimeType: imageMime,
                data: buf.toString("base64"),
                filename: target.basename,
              }),
            ],
          });
          return;
        }

        const content = buf.toString("utf8");
        const allLines = content.split("\n");
        const totalLines = allLines.length;
        const startLine = opts?.offset !== undefined ? Math.max(0, Math.trunc(opts.offset) - 1) : 0;
        if (startLine >= totalLines) {
          throw new Error(
            `Offset ${opts?.offset} is beyond end of file (${totalLines} lines total)`,
          );
        }

        const maxLines =
          opts?.limit !== undefined ? Math.max(1, Math.trunc(opts.limit)) : MAX_INSPECT_LINES;
        const endLimit = Math.min(startLine + maxLines, totalLines);
        const kept: string[] = [];
        let byteCount = 0;
        let truncatedByBytes = false;

        for (let i = startLine; i < endLimit; i++) {
          const line = allLines[i]!;
          const lineBytes = Buffer.byteLength(line, "utf8") + (kept.length > 0 ? 1 : 0);
          if (byteCount + lineBytes > MAX_INSPECT_BYTES) {
            truncatedByBytes = true;
            break;
          }
          kept.push(line);
          byteCount += lineBytes;
        }

        const endLine = startLine + kept.length;
        let text = kept.join("\n");
        if (endLine < totalLines || truncatedByBytes) {
          text += `\n\n[Showing lines ${startLine + 1}-${endLine} of ${totalLines}. Use offset=${endLine + 1} to continue.]`;
        }
        ctx.log({
          type: "inspect",
          op: "inspectFile",
          blocks: [TextBlock.create({ text: path }), TextBlock.create({ text })],
        });
      } catch (err) {
        ctx.log({
          type: "error",
          op: "inspectFile",
          blocks: [
            TextBlock.create({
              text: `${path}: ${err instanceof Error ? err.message : String(err)}`,
            }),
          ],
        });
        throw err;
      }
    },

    async readFile(path: string, encoding?: BufferEncoding): Promise<Uint8Array | string> {
      const target = resolvePath(path);
      const stat = await fs.stat(target, ctx.signal);
      if (stat.size > MAX_READ_BINARY_BYTES) {
        throw new FsError(
          FsTooLargeError.create({
            path: target,
            size: stat.size,
            maxBytes: MAX_READ_BINARY_BYTES,
          }),
          `File too large for readFile(): ${stat.size} bytes (max ${MAX_READ_BINARY_BYTES})`,
        );
      }
      const { bytes } = await fs.read(target, undefined, ctx.signal);
      return encoding !== undefined ? Buffer.from(bytes).toString(encoding) : bytes;
    },

    async glob(pattern: string, opts?: { path?: string; limit?: number }): Promise<string[]> {
      const target = resolvePath(opts?.path ?? ".");
      const result = await fs.glob(
        target,
        {
          pattern,
          hidden: false,
          ...(opts?.limit !== undefined ? { maxResults: opts.limit } : {}),
        },
        ctx.signal,
      );
      return result.entries.map((e) => e.relativePath);
    },

    async grep(
      pattern: string,
      opts?: { path?: string; include?: string; limit?: number },
    ): Promise<{ path: string; line: number; text: string }[]> {
      const target = resolvePath(opts?.path ?? ".");
      const result = await fs.grep(
        target,
        {
          pattern,
          hidden: false,
          ...(opts?.include !== undefined ? { glob: opts.include } : {}),
          ...(opts?.limit !== undefined ? { maxMatches: opts.limit } : {}),
        },
        ctx.signal,
      );
      return result.matches.map((m) => ({
        path: m.relativePath,
        line: m.lineNumber,
        text: m.text,
      }));
    },

    async ls(path?: string, opts?: { limit?: number }): Promise<string[]> {
      if ((path === undefined || path === "." || path === "") && defaultLsRoot) {
        const items = await defaultLsRoot();
        return opts?.limit !== undefined ? items.slice(0, opts.limit) : items;
      }
      const target = resolvePath(path ?? ".");
      const result = await fs.readDir(
        target,
        opts?.limit !== undefined ? { maxEntries: opts.limit } : undefined,
        ctx.signal,
      );
      return result.entries.map((e) => (e.type === "directory" ? `${e.name}/` : e.name));
    },
  };
}

interface MatchRange {
  readonly start: number;
  readonly end: number;
}

const normalizeForMatch = (value: string): string =>
  value
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[“”„‟]/g, '"')
    .replace(/[‐‑‒–—―−]/g, "-")
    .replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, " ");

function findExactOccurrences(content: string, search: string): MatchRange[] {
  const result: MatchRange[] = [];
  let offset = 0;
  while ((offset = content.indexOf(search, offset)) !== -1) {
    result.push({ start: offset, end: offset + search.length });
    offset += search.length;
  }
  return result;
}

function findLineOccurrences(content: string, search: string): MatchRange[] {
  const trailingNewline = search.endsWith("\n");
  const expected = search.split("\n");
  if (trailingNewline) expected.pop();

  const lines = [...content.matchAll(/[^\n]*(?:\n|$)/g)]
    .filter((m) => m[0] !== "")
    .map((m) => {
      const newline = m[0].endsWith("\n");
      const text = newline ? m[0].slice(0, -1) : m[0];
      return {
        start: m.index,
        end: m.index + m[0].length,
        text,
        contentEnd: m.index + text.length - (text.endsWith("\r") ? 1 : 0),
        newline,
      };
    });

  const candidates = lines.flatMap((line, idx) => {
    const actual = lines.slice(idx, idx + expected.length);
    if (actual.length !== expected.length) return [];
    if (
      !actual.every(
        (item, i) =>
          normalizeForMatch(item.text.trimEnd()) === normalizeForMatch(expected[i]!.trimEnd()),
      )
    ) {
      return [];
    }
    const last = actual.at(-1)!;
    if (trailingNewline && !last.newline) return [];
    return [{ start: line.start, end: trailingNewline ? last.end : last.contentEnd }];
  });

  return candidates.reduce<MatchRange[]>((acc, cand) => {
    if (acc.some((m) => m.end > cand.start && m.start < cand.end)) return acc;
    acc.push(cand);
    return acc;
  }, []);
}

function applyStringEdit(
  content: string,
  oldString: string,
  newString: string,
  replaceAll: boolean,
  path: string,
): string {
  if (oldString === newString) {
    throw new Error(`oldString and newString must differ when editing ${path}`);
  }
  const useCrlf = content.includes("\r\n") && !/(^|[^\r])\n/.test(content);
  const search = useCrlf ? oldString.replace(/\r?\n/g, "\r\n") : oldString.replace(/\r\n/g, "\n");
  const replacement = useCrlf
    ? newString.replace(/\r?\n/g, "\r\n")
    : newString.replace(/\r\n/g, "\n");

  let matches = findExactOccurrences(content, search);
  if (matches.length === 0) {
    matches = findLineOccurrences(content, oldString.replace(/\r\n/g, "\n"));
  }
  if (matches.length === 0) {
    throw new Error(`Could not find oldString in ${path}`);
  }
  if (!replaceAll && matches.length > 1) {
    throw new Error(
      `Found ${matches.length} occurrences of oldString in ${path}; pass replaceAll: true or provide more context`,
    );
  }

  let updated = content;
  for (let i = matches.length - 1; i >= 0; i--) {
    const m = matches[i]!;
    updated = updated.slice(0, m.start) + replacement + updated.slice(m.end);
  }
  return updated;
}

export function createWriteCapabilities(options: {
  readonly fs: FsService;
  readonly resolvePath: PathResolver;
  readonly ctx: PtcExecutionContext;
}) {
  const { fs, resolvePath, ctx } = options;

  return {
    async writeFile(path: string, content: string | Uint8Array): Promise<void> {
      try {
        const target = resolvePath(path);
        if (target instanceof OsFsPath) {
          const parentDir = dirname(target.path);
          if (parentDir && parentDir !== target.path) {
            await fs.mkdir(
              OsFsPath.create({
                harnessId: target.harnessId,
                ...(target.executorId !== undefined ? { executorId: target.executorId } : {}),
                path: parentDir,
              }),
              ctx.signal,
            );
          }
        }
        const bytes = typeof content === "string" ? Buffer.from(content, "utf8") : content;
        await fs.write(target, bytes, { create: true, overwrite: true }, ctx.signal);
        ctx.log({
          type: "info",
          op: "writeFile",
          blocks: [TextBlock.create({ text: path })],
        });
      } catch (err) {
        ctx.log({
          type: "error",
          op: "writeFile",
          blocks: [
            TextBlock.create({
              text: `${path}: ${err instanceof Error ? err.message : String(err)}`,
            }),
          ],
        });
        throw err;
      }
    },

    async editFile(
      path: string,
      oldString: string,
      newString: string,
      opts?: { replaceAll?: boolean },
    ): Promise<void> {
      try {
        const target = resolvePath(path);
        const { bytes, version } = await fs.read(target, undefined, ctx.signal);
        const original = Buffer.from(bytes).toString("utf8");
        const updated = applyStringEdit(
          original,
          oldString,
          newString,
          opts?.replaceAll ?? false,
          path,
        );
        await fs.write(
          target,
          Buffer.from(updated, "utf8"),
          { overwrite: true, ...(version !== undefined ? { expectedVersion: version } : {}) },
          ctx.signal,
        );
        ctx.log({
          type: "info",
          op: "editFile",
          blocks: [TextBlock.create({ text: path })],
        });
      } catch (err) {
        ctx.log({
          type: "error",
          op: "editFile",
          blocks: [
            TextBlock.create({
              text: `${path}: ${err instanceof Error ? err.message : String(err)}`,
            }),
          ],
        });
        throw err;
      }
    },
  };
}

export const useFsNamespace = defineSetup(
  (options: {
    readonly name: string;
    readonly description?: string;
    readonly resolvePath: PathResolver;
    readonly defaultLsRoot?: () => Promise<string[]>;
    readonly readonly?: boolean;
  }) => {
    const fs = inject(FsService);

    usePtcNamespace({
      name: options.name,
      description: options.description,
      declarations: options.readonly
        ? `declare const ${options.name}: FsReadCapabilities;`
        : `declare const ${options.name}: FsReadCapabilities & FsWriteCapabilities;`,
      requires: [fsDeclaration],
      create: (ctx: PtcExecutionContext) =>
        options.readonly
          ? createReadCapabilities({
              fs,
              resolvePath: options.resolvePath,
              ctx,
              defaultLsRoot: options.defaultLsRoot,
            })
          : {
              ...createReadCapabilities({
                fs,
                resolvePath: options.resolvePath,
                ctx,
                defaultLsRoot: options.defaultLsRoot,
              }),
              ...createWriteCapabilities({ fs, resolvePath: options.resolvePath, ctx }),
            },
    });
  },
);

export const useScratchNamespace = defineSetup((dir: () => string) => {
  const harnessId = inject(HarnessIdentityService).id;
  useFsNamespace({
    name: "Scratch",
    description: "Session scratch & spill directory",
    resolvePath: (rawPath) =>
      createOsPathResolver(OsFsPath.create({ harnessId, path: dir() }))(rawPath),
  });
});

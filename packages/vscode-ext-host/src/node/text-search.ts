import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { ExcludeSettingOptions, Range, Uri, type CancellationToken } from "@harness/vscode-types";
import type { GlobPattern } from "../vscode/workspace.ts";
import {
  createFileSearchScopes,
  readRipgrepRecords,
  ripgrepFileOptions,
  type SearchConfiguration,
} from "./file-search.ts";
import { getRipgrepPath } from "./ripgrep.ts";

export interface TextSearchQuery {
  pattern: string;
  isMultiline?: boolean;
  isRegExp?: boolean;
  isCaseSensitive?: boolean;
  isWordMatch?: boolean;
}

export interface FindTextInFilesOptions {
  include?: GlobPattern;
  exclude?: GlobPattern;
  useDefaultExcludes?: boolean;
  maxResults?: number;
  useIgnoreFiles?: boolean;
  useGlobalIgnoreFiles?: boolean;
  useParentIgnoreFiles?: boolean;
  followSymlinks?: boolean;
  encoding?: string;
  previewOptions?: { matchLines: number; charsPerLine: number };
  beforeContext?: number;
  afterContext?: number;
}

export type TextSearchResult =
  | { uri: Uri; ranges: Range | Range[]; preview: { text: string; matches: Range | Range[] } }
  | { uri: Uri; text: string; lineNumber: number };

type RipgrepString = { text: string } | { bytes: string };
type RipgrepRecord =
  | {
      type: "match";
      data: {
        path: RipgrepString;
        lines: RipgrepString;
        line_number: number;
        submatches: { start: number; end: number }[];
      };
    }
  | { type: "context"; data: { path: RipgrepString; lines: RipgrepString; line_number: number } }
  | { type: "begin" | "end"; data: { path: RipgrepString } }
  | { type: "summary" };

function decode(value: RipgrepString): Buffer {
  return "text" in value ? Buffer.from(value.text) : Buffer.from(value.bytes, "base64");
}

const encodingAliases: Readonly<Record<string, string>> = {
  utf8bom: "utf8",
  utf16le: "utf-16le",
  utf16be: "utf-16be",
  shiftjis: "shift-jis",
  eucjp: "euc-jp",
  euckr: "euc-kr",
  koi8r: "koi8-r",
  koi8u: "koi8-u",
  big5hkscs: "big5-hkscs",
  macroman: "x-mac-roman",
};

function searchArguments(
  query: TextSearchQuery,
  options: FindTextInFilesOptions,
  config: SearchConfiguration,
): string[] {
  const args = [
    "--json",
    "--crlf",
    ...ripgrepFileOptions(
      {
        followSymlinks: options.followSymlinks,
        useIgnoreFiles: {
          local: options.useIgnoreFiles,
          parent: options.useParentIgnoreFiles,
          global: options.useGlobalIgnoreFiles,
        },
      },
      config,
    ),
  ];
  const literalMultiline = !query.isRegExp && query.pattern.includes("\n");
  const pattern = literalMultiline
    ? query.pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\r?\n/g, "\\r?\\n")
    : query.pattern;
  if (query.isRegExp || literalMultiline) args.push("--engine", "auto");
  else args.push("--fixed-strings");
  if (query.isMultiline || literalMultiline) args.push("--multiline");
  args.push(query.isCaseSensitive ? "--case-sensitive" : "--ignore-case");
  if (query.isWordMatch) args.push("--word-regexp");
  if (options.beforeContext) args.push("--before-context", String(options.beforeContext));
  if (options.afterContext) args.push("--after-context", String(options.afterContext));
  const encoding = (options.encoding ?? config.get("files.encoding", "") ?? "").toLowerCase();
  if (encoding)
    args.push(
      "--encoding",
      encodingAliases[encoding] ?? encoding.replace(/^windows(\d+)$/, "windows-$1"),
    );
  const glob = typeof options.include === "string" ? options.include : options.include?.pattern;
  const basenameGlob = glob?.split("/").at(-1);
  // A file type filter preserves ignore files, which a ripgrep glob override would bypass.
  if (basenameGlob && /^[\w.*?-]+$/.test(basenameGlob))
    args.push("--type-add", `harnesssearch:${basenameGlob}`, "--type", "harnesssearch");
  args.push(`--regexp=${pattern}`, "--", ".");
  return args;
}

function makeMatch(
  uri: Uri,
  data: Extract<RipgrepRecord, { type: "match" }>["data"],
  count: number,
  preview: FindTextInFilesOptions["previewOptions"],
): Extract<TextSearchResult, { ranges: unknown }> {
  const bytes = decode(data.lines);
  const firstLine = data.line_number - 1;
  let line = firstLine;
  let column = 0;
  let previous = 0;
  function advance(offset: number) {
    // Ripgrep reports byte offsets, while extension positions count UTF-16 code units.
    const lines = bytes.subarray(previous, offset).toString().split("\n");
    const lastLine = lines.at(-1)!;
    const length = bytes[offset] === 10 ? lastLine.replace(/\r$/, "").length : lastLine.length;
    if (lines.length > 1) {
      line += lines.length - 1;
      column = length;
    } else column += length;
    previous = offset;
    return [line, column] as const;
  }
  const submatches = data.submatches.length ? data.submatches : [{ start: 0, end: 0 }];
  const ranges = submatches.slice(0, count).map(({ start, end }) => {
    const [startLine, startColumn] = advance(start);
    const [endLine, endColumn] = advance(end);
    return new Range(startLine, startColumn, endLine, endColumn);
  });
  const first = ranges[0]!;
  const last = ranges.at(-1)!;
  let text = bytes.toString();
  const withoutTrailingLineBreak = text.replace(/\r?\n$/, "");
  if (last.end.line - firstLine < withoutTrailingLineBreak.split("\n").length)
    text = withoutTrailingLineBreak;
  let startColumn = 0;
  if (preview && preview.matchLines === 1 && last.end.line === firstLine) {
    const matchWidth = last.end.character - first.start.character;
    const width = Math.max(matchWidth, preview.charsPerLine);
    const leading = Math.min(Math.floor(preview.charsPerLine / 5), width - matchWidth);
    startColumn = Math.max(0, first.start.character - leading);
    text = text.slice(startColumn, startColumn + width);
  }
  const matches = ranges.map(
    (range) =>
      new Range(
        range.start.line - firstLine,
        range.start.character - startColumn,
        range.end.line - firstLine,
        range.end.character - startColumn,
      ),
  );
  return {
    uri,
    ranges: ranges.length === 1 ? ranges[0]! : ranges,
    preview: { text, matches: matches.length === 1 ? matches[0]! : matches },
  };
}

function textSearchScopes(
  roots: readonly string[],
  options: FindTextInFilesOptions,
  config: SearchConfiguration,
) {
  const include = options.include ?? "**/*";
  const filter = {
    exclude: options.exclude ? [options.exclude] : undefined,
    useExcludeSettings: options.useDefaultExcludes
      ? ExcludeSettingOptions.FilesExclude
      : ExcludeSettingOptions.None,
  };
  if (typeof include === "string") return createFileSearchScopes(roots, [include], filter, config);

  const uri = include.baseUri && Uri.from(include.baseUri);
  if (uri && (uri.scheme !== "file" || uri.authority)) return [];
  const base = uri?.fsPath ?? include.base;
  if (!base) return [];
  const directory = resolve(base);
  const root = [...roots]
    .sort((left, right) => right.length - left.length)
    .find((candidate) => {
      const fromRoot = relative(resolve(candidate), directory);
      return !isAbsolute(fromRoot) && fromRoot !== ".." && !fromRoot.startsWith(`..${sep}`);
    });
  if (!root) return [];

  const [workspace] = createFileSearchScopes([root], ["**/*"], filter, config);
  const [scope] = createFileSearchScopes(
    [],
    [include],
    { useExcludeSettings: ExcludeSettingOptions.None },
    config,
  );
  if (!workspace || !scope) return [];
  return [{ root: workspace.root, matches: (file: string) => scope.matches(file) && workspace.matches(file) }];
}

export async function findWorkspaceText(
  roots: readonly string[],
  query: TextSearchQuery,
  options: FindTextInFilesOptions,
  config: SearchConfiguration,
  report: (result: TextSearchResult) => void,
  token?: CancellationToken,
  requestSignal?: AbortSignal,
): Promise<{ limitHit: boolean }> {
  const limit = Math.floor(options.maxResults ?? Infinity);
  if (!roots.length || !query.pattern || !(limit > 0) || token?.isCancellationRequested)
    return { limitHit: false };
  const controller = new AbortController();
  const signal = requestSignal
    ? AbortSignal.any([requestSignal, controller.signal])
    : controller.signal;
  const subscription = token?.onCancellationRequested?.(() => controller.abort());
  try {
    if (signal.aborted) return { limitHit: false };
    const scopes = textSearchScopes(roots, options, config);
    if (!scopes.length) return { limitHit: false };
    const binary = await getRipgrepPath();
    const args = searchArguments(query, options, config);
    const completedFiles = new Set<string>();
    let remaining = limit;
    let lastMatch: { file: string; endLine: number } | undefined;
    for (const { root, matches } of scopes) {
      if (signal.aborted) return { limitHit: false };
      for await (const output of readRipgrepRecords(binary, root, args, "\n", signal)) {
        if (signal.aborted) return { limitHit: false };
        const record = JSON.parse(output) as RipgrepRecord;
        if (record.type === "summary" || record.type === "begin") continue;
        const file = join(root, decode(record.data.path).toString());
        if (completedFiles.has(file) || !matches(file)) continue;
        if (record.type === "end") {
          completedFiles.add(file);
        } else if (record.type === "context") {
          if (
            remaining === 0 &&
            (lastMatch?.file !== file ||
              record.data.line_number > lastMatch.endLine + (options.afterContext ?? 0))
          ) continue;
          const text = decode(record.data.lines).toString().replace(/\r?\n$/, "");
          report({
            uri: Uri.file(file),
            lineNumber: record.data.line_number,
            text: text.slice(0, options.previewOptions?.charsPerLine ?? text.length),
          });
        } else if (record.type === "match") {
          const total = Math.max(1, record.data.submatches.length);
          const count = Math.min(remaining, total);
          if (count > 0) {
            const result = makeMatch(Uri.file(file), record.data, count, options.previewOptions);
            const last = Array.isArray(result.ranges) ? result.ranges.at(-1)! : result.ranges;
            lastMatch = { file, endLine: last.end.line + 1 };
            report(result);
          }
          remaining -= count;
          if (signal.aborted) return { limitHit: false };
          if (count < total) return { limitHit: true };
        }
      }
    }
    return { limitHit: false };
  } catch (error) {
    if (signal.aborted || token?.isCancellationRequested) return { limitHit: false };
    throw error;
  } finally {
    subscription?.dispose();
  }
}

import { OsFsPath, type FsExecutorId } from "@harness/fs";

export interface ScmResourceUriLike {
  readonly scheme: string;
  readonly authority?: string;
  readonly path: string;
  readonly query?: string;
  readonly fsPath?: string;
  toString?: () => string;
}

export interface ResolvedScmPath {
  readonly path: OsFsPath;
  readonly root?: OsFsPath;
  readonly relativePath?: string;
}

const HARNESS_FS_URI_RE = /^harness-fs:\/\/([^/?#]*)([^?#]*)(?:\?([^#]*))?/;
const FILE_URI_RE = /^file:\/\/([^/?#]*)([^?#]*)/;
const WIN32_URI_DRIVE_RE = /^\/[A-Za-z]:(?:\/|$)/;
const WIN32_URI_UNC_RE = /^\/\/[^/]+\/[^/]+/;

function safeDecode(value: string): string | undefined {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

function encodeUriPathSegments(slashedPath: string): string {
  return slashedPath
    .split("/")
    .map((segment, index) =>
      index === 1 && /^[A-Za-z]:$/.test(segment) ? segment : encodeURIComponent(segment),
    )
    .join("/");
}

function parseHarnessFsParts(
  authority: string,
  decodedPath: string,
  query: string,
): OsFsPath | undefined {
  const decodedAuth = safeDecode(authority);
  if (decodedAuth === undefined) return undefined;
  const params = new URLSearchParams(query);
  const atIndex = decodedAuth.indexOf("@");
  const authHarness = atIndex >= 0 ? decodedAuth.slice(0, atIndex) : decodedAuth;
  const authExecutor =
    atIndex >= 0 && atIndex < decodedAuth.length - 1 ? decodedAuth.slice(atIndex + 1) : undefined;
  const harnessId = params.get("harness") ?? authHarness;
  const executorId = params.get("executor") ?? authExecutor;
  if (!harnessId) return undefined;

  let nativePath = decodedPath;
  if (WIN32_URI_DRIVE_RE.test(nativePath)) {
    nativePath = nativePath.slice(1).replaceAll("/", "\\");
  } else if (WIN32_URI_UNC_RE.test(nativePath)) {
    nativePath = nativePath.replaceAll("/", "\\");
  }
  try {
    return OsFsPath.create({
      harnessId: harnessId as OsFsPath["harnessId"],
      ...(executorId ? { executorId: executorId as FsExecutorId } : {}),
      path: nativePath,
    });
  } catch {
    return undefined;
  }
}

function parseHarnessFsString(raw: string): OsFsPath | undefined {
  const match = HARNESS_FS_URI_RE.exec(raw);
  if (!match) return undefined;
  const decodedPath = safeDecode(match[2] ?? "");
  if (decodedPath === undefined) return undefined;
  return parseHarnessFsParts(match[1] ?? "", decodedPath, match[3] ?? "");
}

function parseFileUriString(raw: string): string | undefined {
  const match = FILE_URI_RE.exec(raw);
  if (!match) return undefined;
  const authority = safeDecode(match[1] ?? "");
  const decodedPath = safeDecode(match[2] ?? "");
  if (authority === undefined || decodedPath === undefined) return undefined;
  if (authority && authority.toLowerCase() !== "localhost") {
    return `\\\\${authority}${decodedPath.replaceAll("/", "\\")}`;
  }
  if (WIN32_URI_DRIVE_RE.test(decodedPath)) {
    return decodedPath.slice(1).replaceAll("/", "\\");
  }
  return decodedPath;
}

function extractFileUriNativePath(uri: ScmResourceUriLike): string | undefined {
  if (uri.authority && uri.authority.toLowerCase() !== "localhost") {
    return `\\\\${uri.authority}${uri.path.replaceAll("/", "\\")}`;
  }
  if (uri.authority === undefined && typeof uri.toString === "function") {
    const serialized = uri.toString();
    if (serialized.startsWith("file://")) {
      const parsed = parseFileUriString(serialized);
      if (parsed !== undefined) return parsed;
    }
  }
  if (WIN32_URI_DRIVE_RE.test(uri.path)) {
    return uri.path.slice(1).replaceAll("/", "\\");
  }
  if (WIN32_URI_UNC_RE.test(uri.path)) {
    return uri.path.replaceAll("/", "\\");
  }
  if (
    uri.fsPath &&
    (uri.fsPath.startsWith("/") ||
      /^[A-Za-z]:[\\/]/.test(uri.fsPath) ||
      uri.fsPath.startsWith("\\\\"))
  ) {
    return uri.fsPath;
  }
  return uri.path || undefined;
}

function matchOsPathToRoots(path: OsFsPath, roots: readonly OsFsPath[]): ResolvedScmPath {
  const sorted = [...roots].sort((a, b) => b.path.length - a.path.length);
  for (const root of sorted) {
    const relativePath = path.relativeTo(root);
    if (relativePath !== undefined) {
      return { path, root, relativePath };
    }
  }
  return { path };
}

function matchNativePathToRoots(
  nativePath: string,
  roots: readonly OsFsPath[],
): ResolvedScmPath | undefined {
  const sorted = [...roots].sort(
    (a, b) =>
      Number(a.executorId !== undefined) - Number(b.executorId !== undefined) ||
      b.path.length - a.path.length,
  );
  for (const root of sorted) {
    let candidate: OsFsPath;
    try {
      candidate = OsFsPath.create({
        harnessId: root.harnessId,
        ...(root.executorId !== undefined ? { executorId: root.executorId } : {}),
        path: nativePath,
      });
    } catch {
      continue;
    }
    const relativePath = candidate.relativeTo(root);
    if (relativePath !== undefined) {
      return {
        path: relativePath ? root.join(relativePath) : root,
        root,
        relativePath,
      };
    }
  }
  return undefined;
}

export function isFileLikeScheme(scheme: string): boolean {
  return scheme === "file" || scheme === "harness-fs";
}

export function resolveUriLikePath(
  uri: ScmResourceUriLike,
  roots: readonly OsFsPath[],
): ResolvedScmPath | undefined {
  if (uri.scheme === "harness-fs") {
    const parsed =
      uri.authority !== undefined || uri.query !== undefined
        ? parseHarnessFsParts(uri.authority ?? "", uri.path, uri.query ?? "")
        : typeof uri.toString === "function"
          ? parseHarnessFsString(uri.toString())
          : undefined;
    return parsed ? matchOsPathToRoots(parsed, roots) : undefined;
  }
  if (uri.scheme === "file") {
    const nativePath = extractFileUriNativePath(uri);
    return nativePath ? matchNativePathToRoots(nativePath, roots) : undefined;
  }
  return undefined;
}

export function resolveRawPathOrUri(
  raw: string,
  roots: readonly OsFsPath[],
): ResolvedScmPath | undefined {
  if (raw.startsWith("harness-fs://")) {
    const parsed = parseHarnessFsString(raw);
    return parsed ? matchOsPathToRoots(parsed, roots) : undefined;
  }
  if (raw.startsWith("file://")) {
    const nativePath = parseFileUriString(raw);
    return nativePath ? matchNativePathToRoots(nativePath, roots) : undefined;
  }
  return matchNativePathToRoots(raw, roots);
}

export function displayPathForUriLike(uri: ScmResourceUriLike): string {
  if (uri.scheme === "harness-fs") {
    const parsed =
      uri.authority !== undefined || uri.query !== undefined
        ? parseHarnessFsParts(uri.authority ?? "", uri.path, uri.query ?? "")
        : typeof uri.toString === "function"
          ? parseHarnessFsString(uri.toString())
          : undefined;
    if (parsed) return parsed.display;
  }
  if (uri.scheme === "file") {
    const nativePath = extractFileUriNativePath(uri);
    if (nativePath) return nativePath;
  }
  return uri.fsPath || uri.path;
}

export function formatScmPathUri(path: OsFsPath, isRemoteHarness = false): string {
  const win32 = !path.path.startsWith("/");
  if (path.executorId === undefined && !isRemoteHarness) {
    if (win32) {
      const slashed = path.path.replaceAll("\\", "/");
      if (slashed.startsWith("//")) {
        const rest = slashed.slice(2);
        const slash = rest.indexOf("/");
        const authority = slash >= 0 ? rest.slice(0, slash) : rest;
        const uncPath = slash >= 0 ? rest.slice(slash) : "/";
        return `file://${encodeURIComponent(authority)}${encodeUriPathSegments(uncPath)}`;
      }
      const drivePath = slashed.startsWith("/") ? slashed : `/${slashed}`;
      return `file://${encodeUriPathSegments(drivePath)}`;
    }
    return `file://${encodeUriPathSegments(path.path)}`;
  }
  const authority = encodeURIComponent(
    path.executorId !== undefined ? `${path.harnessId}@${path.executorId}` : path.harnessId,
  );
  const slashed = win32 ? path.path.replaceAll("\\", "/") : path.path;
  const uriPath = slashed.startsWith("/") ? slashed : `/${slashed}`;
  const params = new URLSearchParams({ harness: path.harnessId });
  if (path.executorId !== undefined) params.set("executor", path.executorId);
  return `harness-fs://${authority}${encodeUriPathSegments(uriPath)}?${params.toString()}`;
}

export function formatNativePathAsFileUri(nativePath: string): string {
  if (nativePath.startsWith("file://") || nativePath.startsWith("harness-fs://")) {
    return nativePath;
  }
  if (nativePath.startsWith("/")) {
    return `file://${encodeUriPathSegments(nativePath)}`;
  }
  const slashed = nativePath.replaceAll("\\", "/");
  if (slashed.startsWith("//")) {
    const rest = slashed.slice(2);
    const slash = rest.indexOf("/");
    const authority = slash >= 0 ? rest.slice(0, slash) : rest;
    const uncPath = slash >= 0 ? rest.slice(slash) : "/";
    return `file://${encodeURIComponent(authority)}${encodeUriPathSegments(uncPath)}`;
  }
  const drivePath = slashed.startsWith("/") ? slashed : `/${slashed}`;
  return `file://${encodeUriPathSegments(drivePath)}`;
}

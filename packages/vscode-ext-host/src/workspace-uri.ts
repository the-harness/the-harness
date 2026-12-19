import { Uri } from "@harness/vscode-types";

export const HARNESS_FS_SCHEME = "harness-fs";

export function isWorkspaceFileScheme(scheme: string | undefined): boolean {
  return scheme === "file" || scheme === HARNESS_FS_SCHEME;
}

export function isWorkspaceFileUri(uri: { readonly scheme?: string } | undefined): boolean {
  return isWorkspaceFileScheme(uri?.scheme);
}

export function isWindowsUriPath(uriPath: string): boolean {
  return /^\/[A-Za-z]:(?:\/|$)/.test(uriPath) || /^\/\/[^/]+\/[^/]+/.test(uriPath);
}

export function isUriCaseSensitive(
  uri: Pick<Uri, "scheme" | "path">,
  localCaseSensitive?: boolean,
): boolean {
  if (uri.scheme === HARNESS_FS_SCHEME) return !isWindowsUriPath(uri.path);
  if (uri.scheme === "file") {
    if (isWindowsUriPath(uri.path)) return false;
    if (localCaseSensitive !== undefined) return localCaseSensitive;
    return typeof process !== "undefined" ? process.platform === "linux" : true;
  }
  return true;
}

function harnessTargetIdentity(uri: Pick<Uri, "authority" | "query">): readonly [string, string] {
  const params = uri.query ? new URLSearchParams(uri.query) : undefined;
  let harness = params?.get("harness") ?? "";
  let executor = params?.get("executor") ?? "";
  if (!harness && uri.authority) {
    let decoded = uri.authority;
    try {
      decoded = decodeURIComponent(uri.authority);
    } catch {
      // Keep raw authority when percent-encoding is malformed.
    }
    const at = decoded.indexOf("@");
    if (at >= 0) {
      harness = decoded.slice(0, at);
      if (!executor) executor = decoded.slice(at + 1);
    } else {
      harness = decoded;
    }
  }
  return [harness, executor];
}

export function workspaceTargetKey(uri: Pick<Uri, "scheme" | "authority" | "query">): string {
  if (uri.scheme === HARNESS_FS_SCHEME) {
    return `${HARNESS_FS_SCHEME}:${JSON.stringify(harnessTargetIdentity(uri))}`;
  }
  if (uri.scheme === "file") {
    return `file://${uri.authority.toLowerCase()}`;
  }
  return `${uri.scheme}://${uri.authority}`;
}

export function sameWorkspaceTarget(
  a: Pick<Uri, "scheme" | "authority" | "query">,
  b: Pick<Uri, "scheme" | "authority" | "query">,
): boolean {
  if (a.scheme !== b.scheme) return false;
  if (a.scheme === HARNESS_FS_SCHEME) return workspaceTargetKey(a) === workspaceTargetKey(b);
  if (a.scheme === "file") return a.authority.toLowerCase() === b.authority.toLowerCase();
  return a.authority === b.authority;
}

export function parseWorkspaceUri(value: string): Uri {
  if (/^[A-Za-z]:(?:[\\/]|$)/.test(value)) return Uri.file(value);
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(value)) return Uri.parse(value);
  return Uri.file(value);
}

export function uriBasename(uri: Pick<Uri, "path">): string {
  const trimmed = uri.path.replace(/\/+$/, "");
  const index = trimmed.lastIndexOf("/");
  const base = index >= 0 ? trimmed.slice(index + 1) : trimmed;
  return base || uri.path;
}

export function uriDirname(uri: Uri): Uri | undefined {
  const trimmed = uri.path.replace(/\/+$/, "");
  if (!trimmed || trimmed === "/" || /^\/[A-Za-z]:$/.test(trimmed)) return undefined;
  const slash = trimmed.lastIndexOf("/");
  if (slash < 0) return undefined;
  const parentPath = slash === 0 ? "/" : trimmed.slice(0, slash);
  if (/^\/[A-Za-z]:$/.test(parentPath)) return uri.with({ path: `${parentPath}/` });
  return uri.with({ path: parentPath });
}

function trimTrailingSlash(value: string): string {
  return value.length > 1 ? value.replace(/\/+$/, "") : value;
}

export function relativeUriPath(
  root: Uri,
  target: Uri,
  caseSensitive?: boolean,
): string | undefined {
  if (!sameWorkspaceTarget(root, target)) return undefined;
  const sensitive = caseSensitive ?? isUriCaseSensitive(target);
  const rootTrim = trimTrailingSlash(root.path);
  const targetTrim = trimTrailingSlash(target.path);
  const rootCmp = sensitive ? rootTrim : rootTrim.toLowerCase();
  const targetCmp = sensitive ? targetTrim : targetTrim.toLowerCase();
  if (targetCmp === rootCmp) return "";
  const prefixCmp = rootCmp === "/" ? "/" : `${rootCmp}/`;
  if (!targetCmp.startsWith(prefixCmp)) return undefined;
  const prefixLen = rootTrim === "/" ? 1 : rootTrim.length + 1;
  if (targetTrim.length === targetCmp.length && rootTrim.length === rootCmp.length) {
    return targetTrim.slice(prefixLen);
  }
  return targetCmp.slice(prefixCmp.length);
}

export function findWorkspaceFolder<T extends { readonly uri: Uri }>(
  folders: readonly T[],
  target: Uri,
  caseSensitive?: boolean,
): T | undefined {
  let best: T | undefined;
  let bestLength = -1;
  for (const folder of folders) {
    if (relativeUriPath(folder.uri, target, caseSensitive) === undefined) continue;
    const length = trimTrailingSlash(folder.uri.path).length;
    if (length > bestLength) {
      best = folder;
      bestLength = length;
    }
  }
  return best;
}

export function findContainingUri(
  roots: readonly Uri[],
  target: Uri,
  caseSensitive?: boolean,
): Uri | undefined {
  let best: Uri | undefined;
  let bestLength = -1;
  for (const root of roots) {
    if (relativeUriPath(root, target, caseSensitive) === undefined) continue;
    const length = trimTrailingSlash(root.path).length;
    if (length > bestLength) {
      best = root;
      bestLength = length;
    }
  }
  return best;
}

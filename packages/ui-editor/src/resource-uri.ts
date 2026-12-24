import { FsPath, OsFsPath, type FsExecutorId } from "@harness/fs";
import type { HarnessId } from "@harness/harness-identity/types";

export interface ResourceUriLike {
  readonly scheme: string;
  readonly authority: string;
  readonly path: string;
  readonly query: string;
  readonly fragment: string;
}

function encodeUriPathSegments(slashedPath: string, preserveDrivePrefix: boolean): string {
  return slashedPath
    .split("/")
    .map((segment, index) => {
      if (preserveDrivePrefix && index === 1 && /^[A-Za-z]:$/.test(segment)) {
        return segment;
      }
      return encodeURIComponent(segment);
    })
    .join("/");
}

function parseWin32OrPosixUriPath(uriPath: string): string {
  if (/^\/[A-Za-z]:(?:\/|$)/.test(uriPath)) {
    const drive = uriPath[1]!.toUpperCase();
    const tail = uriPath.slice(3).replaceAll("/", "\\");
    return `${drive}:${tail || "\\"}`;
  }
  if (/^\/\/[^/]+\/[^/]+/.test(uriPath)) {
    return uriPath.replaceAll("/", "\\");
  }
  return uriPath;
}

export function hasInvalidDotSegments(rawPath: string): boolean {
  return rawPath.split(/[\\/]/).some((part) => part === "." || part === "..");
}

export function resourceUriForPath(path: FsPath, defaultHarnessId?: string): string {
  if (!(path instanceof OsFsPath)) {
    return `harness-fs://${encodeURIComponent(path.harnessId ?? "virtual")}/${encodeURIComponent(path.key)}`;
  }
  const win32 = !path.path.startsWith("/");
  const slashed = win32 ? path.path.replaceAll("\\", "/") : path.path;
  if (
    path.executorId !== undefined ||
    (defaultHarnessId !== undefined && path.harnessId !== defaultHarnessId)
  ) {
    const authority = encodeURIComponent(
      path.executorId !== undefined ? `${path.harnessId}@${path.executorId}` : path.harnessId,
    );
    const rawUriPath = slashed.startsWith("/") ? slashed : `/${slashed}`;
    const encodedPath = encodeUriPathSegments(rawUriPath, win32);
    const params = new URLSearchParams({ harness: path.harnessId });
    if (path.executorId !== undefined) params.set("executor", path.executorId);
    return `harness-fs://${authority}${encodedPath}?${params.toString()}`;
  }
  if (win32) {
    if (slashed.startsWith("//")) {
      const rest = slashed.slice(2);
      const slash = rest.indexOf("/");
      const server = slash >= 0 ? rest.slice(0, slash) : rest;
      const sharePath = slash >= 0 ? rest.slice(slash) : "/";
      return `file://${encodeURIComponent(server)}${encodeUriPathSegments(sharePath, false)}`;
    }
    const rawUriPath = slashed.startsWith("/") ? slashed : `/${slashed}`;
    return `file://${encodeUriPathSegments(rawUriPath, true)}`;
  }
  return `file://${encodeUriPathSegments(slashed, false)}`;
}

export function resolveRenameResourcePath(
  resource: ResourceUriLike,
  sourcePath?: FsPath,
): FsPath | undefined {
  if (resource.fragment) return undefined;
  if (resource.scheme === "file") {
    if (resource.query) return undefined;
    if (hasInvalidDotSegments(resource.path)) {
      throw new Error("Invalid rename path");
    }
    if (!(sourcePath instanceof OsFsPath)) return undefined;
    let nativePath: string;
    if (resource.authority) {
      if (
        /[\\/]/.test(resource.authority) ||
        resource.authority === "." ||
        resource.authority === ".."
      ) {
        throw new Error("Invalid rename path");
      }
      nativePath = `\\\\${resource.authority}${resource.path.replaceAll("/", "\\")}`;
    } else {
      nativePath = parseWin32OrPosixUriPath(resource.path);
    }
    return OsFsPath.create({
      harnessId: sourcePath.harnessId,
      ...(sourcePath.executorId !== undefined ? { executorId: sourcePath.executorId } : {}),
      path: nativePath,
    });
  }

  if (resource.scheme === "harness-fs") {
    if (hasInvalidDotSegments(resource.path)) {
      throw new Error("Invalid rename path");
    }
    let decodedAuth: string;
    try {
      decodedAuth = decodeURIComponent(resource.authority);
    } catch {
      return undefined;
    }
    const params = new URLSearchParams(resource.query);
    const atIndex = decodedAuth.indexOf("@");
    const authHarness = atIndex >= 0 ? decodedAuth.slice(0, atIndex) : decodedAuth;
    const authExecutor =
      atIndex >= 0 && atIndex < decodedAuth.length - 1 ? decodedAuth.slice(atIndex + 1) : undefined;
    const harnessId = (params.get("harness") ?? authHarness) as HarnessId;
    const executorId = (params.get("executor") ?? authExecutor) as FsExecutorId | undefined;
    if (!harnessId) return undefined;
    const nativePath = parseWin32OrPosixUriPath(resource.path);
    return OsFsPath.create({
      harnessId,
      ...(executorId !== undefined ? { executorId } : {}),
      path: nativePath,
    });
  }

  return undefined;
}

export interface ParsedOsPath {
  readonly rootPrefix: string;
  readonly segments: readonly string[];
}

export class InvalidOsPathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidOsPathError";
  }
}

const WIN32_DRIVE_PREFIX_RE = /^[A-Za-z]:[\\/]/;
const WIN32_DRIVE_ROOT_RE = /^([A-Za-z]):\\(.*)$/;

export function toAsciiLowerCase(value: string): string {
  let out = "";
  let changed = false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      if (!changed) {
        out = value.slice(0, i);
        changed = true;
      }
      out += String.fromCharCode(code + 32);
    } else if (changed) {
      out += value[i]!;
    }
  }
  return changed ? out : value;
}

export function detectOsPathPlatform(rawPath: string): "posix" | "win32" {
  if (typeof rawPath !== "string" || rawPath.length === 0) {
    throw new InvalidOsPathError("Path must be a non-empty string");
  }
  if (rawPath.includes("\0")) {
    throw new InvalidOsPathError("Path cannot contain NUL bytes");
  }
  if (rawPath.startsWith("/")) {
    return "posix";
  }
  if (
    WIN32_DRIVE_PREFIX_RE.test(rawPath) ||
    (rawPath.startsWith("\\\\") && !rawPath.startsWith("\\\\\\"))
  ) {
    return "win32";
  }
  throw new InvalidOsPathError(
    `OS path must be POSIX absolute, Windows drive-absolute, or UNC: ${rawPath}`,
  );
}

export function parseAndNormalizeOsPath(
  platform: "posix" | "win32",
  rawPath: string,
  allowDotDot: boolean,
): ParsedOsPath {
  if (typeof rawPath !== "string" || rawPath.length === 0) {
    throw new InvalidOsPathError("Path must be a non-empty string");
  }
  if (rawPath.includes("\0")) {
    throw new InvalidOsPathError("Path cannot contain NUL bytes");
  }

  if (platform === "posix") {
    if (!rawPath.startsWith("/")) {
      throw new InvalidOsPathError(`POSIX path must be absolute: ${rawPath}`);
    }
    const segments: string[] = [];
    for (const part of rawPath.split("/")) {
      if (part === "" || part === ".") continue;
      if (part === "..") {
        if (!allowDotDot) {
          throw new InvalidOsPathError(`Unresolved '..' segment in POSIX path: ${rawPath}`);
        }
        segments.pop();
        continue;
      }
      segments.push(part);
    }
    return { rootPrefix: "/", segments };
  }

  const normalizedSlashes = rawPath.replaceAll("/", "\\");
  const driveMatch = WIN32_DRIVE_ROOT_RE.exec(normalizedSlashes);
  if (driveMatch) {
    const driveLetter = driveMatch[1]!.toUpperCase();
    const rest = driveMatch[2]!;
    const segments: string[] = [];
    for (const part of rest.split("\\")) {
      if (part === "" || part === ".") continue;
      if (part === "..") {
        if (!allowDotDot) {
          throw new InvalidOsPathError(`Unresolved '..' segment in Windows path: ${rawPath}`);
        }
        segments.pop();
        continue;
      }
      segments.push(part);
    }
    return { rootPrefix: `${driveLetter}:\\`, segments };
  }

  if (normalizedSlashes.startsWith("\\\\") && !normalizedSlashes.startsWith("\\\\\\")) {
    const parts = normalizedSlashes.slice(2).split("\\");
    const server = parts[0];
    const share = parts[1];
    if (
      !server ||
      !share ||
      server === "." ||
      server === ".." ||
      share === "." ||
      share === ".."
    ) {
      throw new InvalidOsPathError(`Invalid Windows UNC path: ${rawPath}`);
    }
    const segments: string[] = [];
    for (let i = 2; i < parts.length; i += 1) {
      const part = parts[i]!;
      if (part === "" || part === ".") continue;
      if (part === "..") {
        if (!allowDotDot) {
          throw new InvalidOsPathError(`Unresolved '..' segment in UNC path: ${rawPath}`);
        }
        segments.pop();
        continue;
      }
      segments.push(part);
    }
    return { rootPrefix: `\\\\${server}\\${share}`, segments };
  }

  throw new InvalidOsPathError(`Windows path must be drive-absolute or UNC: ${rawPath}`);
}

export function formatParsedOsPath(platform: "posix" | "win32", parsed: ParsedOsPath): string {
  if (parsed.segments.length === 0) {
    return parsed.rootPrefix;
  }
  if (platform === "posix") {
    return `/${parsed.segments.join("/")}`;
  }
  if (parsed.rootPrefix.endsWith("\\")) {
    return `${parsed.rootPrefix}${parsed.segments.join("\\")}`;
  }
  return `${parsed.rootPrefix}\\${parsed.segments.join("\\")}`;
}

export function normalizeOsPathString(
  platform: "posix" | "win32",
  rawPath: string,
  allowDotDot = false,
): string {
  return formatParsedOsPath(platform, parseAndNormalizeOsPath(platform, rawPath, allowDotDot));
}

export function normalizeAutoOsPathString(rawPath: string, allowDotDot = false): string {
  const platform = detectOsPathPlatform(rawPath);
  return formatParsedOsPath(platform, parseAndNormalizeOsPath(platform, rawPath, allowDotDot));
}

export function isRootOsPathString(platform: "posix" | "win32", rawPath: string): boolean {
  try {
    return parseAndNormalizeOsPath(platform, rawPath, false).segments.length === 0;
  } catch {
    return false;
  }
}

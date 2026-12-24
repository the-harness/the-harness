import type { Branded } from "@harness/brand";
import type { HarnessId } from "@harness/harness-identity/types";
import {
  ExtensibleVariants,
  variant,
  type VariantConstructor,
  type VariantProps,
} from "@harness/variants";
import { z } from "zod";
import { FsError, FsInvalidPathError, FsUnsupportedError } from "./errors.ts";
import {
  formatParsedOsPath,
  InvalidOsPathError,
  normalizeAutoOsPathString,
  parseAndNormalizeOsPath,
  toAsciiLowerCase,
} from "./path-lexical.ts";

export type FsExecutorId = Branded<"RemoteExecutorId">;

const VALID_OS_PATH_KEYS: ReadonlySet<string> = new Set(["harnessId", "executorId", "path"]);
const CACHED_KEY = Symbol("osFsPathKey");
const CACHED_BASENAME = Symbol("osFsPathBasename");

function normalizeAutoOrThrow(rawPath: string, path?: FsPath): string {
  try {
    return normalizeAutoOsPathString(rawPath, false);
  } catch (error) {
    if (error instanceof InvalidOsPathError) {
      throw new FsError(FsInvalidPathError.create({ path }), error.message, { cause: error });
    }
    throw error;
  }
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const entries: string[] = [];
  for (const key of keys) {
    const entryValue = record[key];
    if (entryValue === undefined) continue;
    entries.push(`${JSON.stringify(key)}:${stableStringify(entryValue)}`);
  }
  return `{${entries.join(",")}}`;
}

export function canonicalVariantKey(path: FsPath): string {
  return stableStringify(ExtensibleVariants.serialize(path));
}

// Extensible: concrete and virtual filesystem path variants extend FsPath.
@variant("core:fs:path")
export abstract class FsPath extends ExtensibleVariants.withFields({
  /** Owning HarnessId, or undefined for Surface-local paths. */
  harnessId: z.custom<HarnessId>((v) => typeof v === "string" && v.length > 0).optional(),
}) {
  /** Offline-available short name (tab title, file name). */
  abstract readonly basename: string;
  /** Offline-available display path or subtitle. */
  abstract readonly display: string;

  /** Canonical identity key used for working copy reuse, tab dedup, and watch indexing. */
  get key(): string {
    return canonicalVariantKey(this);
  }

  equals(other: FsPath): boolean {
    return this.key === other.key;
  }

  /** Relative POSIX-style path from root, "" when equal, or undefined if outside root. */
  relativeTo(root: FsPath): string | undefined {
    return this.equals(root) ? "" : undefined;
  }

  isWithin(root: FsPath): boolean {
    return this.relativeTo(root) !== undefined;
  }
}

export function assertValidOsFsPath(path: OsFsPath): void {
  if (!(path instanceof OsFsPath)) {
    throw new FsError(FsInvalidPathError.create(), "Expected an OsFsPath instance");
  }
  if (ExtensibleVariants.isFallback(path)) {
    throw new FsError(
      FsUnsupportedError.create({ path }),
      "Fallback OsFsPath variant is not allowed",
    );
  }
  for (const key of Object.keys(path)) {
    if (!VALID_OS_PATH_KEYS.has(key)) {
      throw new FsError(FsInvalidPathError.create({ path }), `Unexpected OsFsPath property: ${key}`);
    }
  }
  if (typeof path.harnessId !== "string" || path.harnessId.length === 0) {
    throw new FsError(FsInvalidPathError.create({ path }), "OsFsPath requires a non-empty harnessId");
  }
  if (
    path.executorId !== undefined &&
    (typeof path.executorId !== "string" || path.executorId.length === 0)
  ) {
    throw new FsError(
      FsInvalidPathError.create({ path }),
      "OsFsPath executorId must be a non-empty string",
    );
  }
  const normalized = normalizeAutoOrThrow(path.path, path);
  if (normalized !== path.path) {
    throw new FsError(
      FsInvalidPathError.create({ path }),
      `OsFsPath is not lexically normalized: ${path.path}`,
    );
  }
}

@variant("core:fs:os")
export class OsFsPath extends FsPath.withFields({
  harnessId: z.custom<HarnessId>((v) => typeof v === "string" && v.length > 0),
  executorId: z.custom<FsExecutorId>((v) => typeof v === "string" && v.length > 0).optional(),
  path: z.string(),
}) {

  // Override ExtensibleVariants.create to enforce lexical normalization and validation.
  static override create<T extends ExtensibleVariants>(
    this: new (props?: any) => T,
    ...args: keyof VariantProps<T> extends never
      ? [props?: VariantProps<T>]
      : {} extends VariantProps<T>
        ? [props?: VariantProps<T>]
        : [props: VariantProps<T>]
  ): T {
    const input = args[0] as Record<string, unknown> | undefined;
    if (typeof input !== "object" || input === null) {
      throw new FsError(FsInvalidPathError.create(), "OsFsPath input must be an object");
    }
    const harnessId = input["harnessId"];
    if (typeof harnessId !== "string" || harnessId.length === 0) {
      throw new FsError(FsInvalidPathError.create(), "OsFsPath requires a non-empty harnessId");
    }
    const executorId = input["executorId"];
    if (executorId !== undefined && (typeof executorId !== "string" || executorId.length === 0)) {
      throw new FsError(
        FsInvalidPathError.create(),
        "OsFsPath executorId must be a non-empty string",
      );
    }
    const rawPath = input["path"];
    if (typeof rawPath !== "string") {
      throw new FsError(FsInvalidPathError.create(), "Path must be a non-empty string");
    }
    const normalizedPath = normalizeAutoOrThrow(rawPath);
    const props: Record<string, unknown> = {
      ...input,
      harnessId,
      path: normalizedPath,
    };
    if (executorId === undefined) {
      delete props["executorId"];
    }
    return super.create(props as never) as unknown as T;
  }

  static override schema<T extends ExtensibleVariants>(
    this: VariantConstructor<T>,
  ): z.ZodType<T> {
    return z.custom<T>(
      (val) => {
        if (!(val instanceof this)) return false;
        if (val instanceof OsFsPath) {
          try {
            assertValidOsFsPath(val);
          } catch {
            return false;
          }
        }
        return true;
      },
      { message: `Expected valid instance of ${this.name || "OsFsPath"}` },
    );
  }

  override get basename(): string {
    const cached = (this as Record<symbol, unknown>)[CACHED_BASENAME];
    if (typeof cached === "string") return cached;
    const platform = this.path.startsWith("/") ? "posix" : "win32";
    const parsed = parseAndNormalizeOsPath(platform, this.path, false);
    const computed =
      parsed.segments.length === 0 ? parsed.rootPrefix : parsed.segments[parsed.segments.length - 1]!;
    if (Object.isExtensible(this)) {
      Object.defineProperty(this, CACHED_BASENAME, {
        value: computed,
        enumerable: false,
      });
    }
    return computed;
  }

  override get display(): string {
    return this.path;
  }

  override get key(): string {
    const cached = (this as Record<symbol, unknown>)[CACHED_KEY];
    if (typeof cached === "string") return cached;
    const keyPath = this.path.startsWith("/") ? this.path : toAsciiLowerCase(this.path);
    const computed = stableStringify(["core:fs:os", this.harnessId, this.executorId ?? null, keyPath]);
    if (Object.isExtensible(this)) {
      Object.defineProperty(this, CACHED_KEY, {
        value: computed,
        enumerable: false,
      });
    }
    return computed;
  }

  join(...segments: readonly string[]): OsFsPath {
    const platform = this.path.startsWith("/") ? "posix" : "win32";
    const parsed = parseAndNormalizeOsPath(platform, this.path, false);
    const nextSegments = [...parsed.segments];
    const splitter = platform === "win32" ? /[\\/]/ : "/";
    for (const rawSegment of segments) {
      if (typeof rawSegment !== "string") {
        throw new FsError(FsInvalidPathError.create({ path: this }), "Path segment must be a string");
      }
      if (rawSegment.includes("\0")) {
        throw new FsError(
          FsInvalidPathError.create({ path: this }),
          "Path segment cannot contain NUL bytes",
        );
      }
      for (const part of rawSegment.split(splitter)) {
        if (part === "" || part === ".") continue;
        if (part === "..") {
          nextSegments.pop();
          continue;
        }
        nextSegments.push(part);
      }
    }
    const nextPath = formatParsedOsPath(platform, {
      rootPrefix: parsed.rootPrefix,
      segments: nextSegments,
    });
    return OsFsPath.create({
      harnessId: this.harnessId,
      ...(this.executorId !== undefined ? { executorId: this.executorId } : {}),
      path: nextPath,
    });
  }

  override relativeTo(root: FsPath): string | undefined {
    if (!(root instanceof OsFsPath)) {
      return undefined;
    }
    if (ExtensibleVariants.isFallback(this) || ExtensibleVariants.isFallback(root)) {
      return undefined;
    }
    if (this.harnessId !== root.harnessId || this.executorId !== root.executorId) {
      return undefined;
    }
    const selfPlatform = this.path.startsWith("/") ? "posix" : "win32";
    const rootPlatform = root.path.startsWith("/") ? "posix" : "win32";
    if (selfPlatform !== rootPlatform) {
      return undefined;
    }
    const selfParsed = parseAndNormalizeOsPath(selfPlatform, this.path, false);
    const rootParsed = parseAndNormalizeOsPath(rootPlatform, root.path, false);
    const fold = selfPlatform === "win32" ? toAsciiLowerCase : (s: string) => s;
    if (fold(selfParsed.rootPrefix) !== fold(rootParsed.rootPrefix)) {
      return undefined;
    }
    if (selfParsed.segments.length < rootParsed.segments.length) {
      return undefined;
    }
    for (let i = 0; i < rootParsed.segments.length; i += 1) {
      if (fold(selfParsed.segments[i]!) !== fold(rootParsed.segments[i]!)) {
        return undefined;
      }
    }
    return selfParsed.segments.slice(rootParsed.segments.length).join("/");
  }
}

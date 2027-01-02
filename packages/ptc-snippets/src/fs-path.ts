import { posix } from "node:path";
import { brandedSchema } from "@harness/brand/zod";
import { FsError, FsInvalidPathError, FsPath } from "@harness/fs";
import type { SessionId } from "@harness/session-manager/types";
import { variant, type VariantConstructor, type VariantProps } from "@harness/variants";
import { z } from "zod";

export function normalizeSnippetPath(raw: string): string {
  let clean = raw.replaceAll("\\", "/").trim();
  if (clean.startsWith("snippet://")) clean = clean.slice("snippet://".length);
  else if (clean.startsWith("@")) clean = clean.slice(1);
  clean = clean.replace(/^\/+/, "");
  if (clean === "" || clean === ".") return "";
  const normalized = posix.normalize(clean);
  if (normalized === ".") return "";
  if (normalized === ".." || normalized.startsWith("../")) {
    throw new FsError(FsInvalidPathError.create(), "PtcSnippetFsPath cannot escape snippet://");
  }
  return normalized.replace(/\/+$/, "");
}

@variant("core:ptc-snippets:fs-path")
export class PtcSnippetFsPath extends FsPath.withFields({
  path: z.string(),
  sessionId: brandedSchema<SessionId>(z.string()).optional(),
}) {
  static override create<T extends PtcSnippetFsPath>(
    this: VariantConstructor<T>,
    props?: VariantProps<T>,
  ): T {
    const input = (props ?? {}) as Record<string, unknown>;
    if (input.path !== undefined && typeof input.path !== "string") {
      throw new FsError(FsInvalidPathError.create(), "PtcSnippetFsPath path must be a string");
    }
    const path = normalizeSnippetPath((input.path as string | undefined) ?? "");
    const next: Record<string, unknown> = { ...input, path };
    if (next.harnessId === undefined) delete next.harnessId;
    if (next.sessionId === undefined) delete next.sessionId;
    return super.create(next as never) as unknown as T;
  }

  override get basename(): string {
    return this.path !== "" ? posix.basename(this.path) : "snippets";
  }

  override get display(): string {
    return this.path === "" ? "snippet://" : `snippet://${this.path}`;
  }

  join(...segments: readonly string[]): PtcSnippetFsPath {
    const joined = posix.join(this.path, ...segments.map((s) => s.replaceAll("\\", "/")));
    return PtcSnippetFsPath.create({
      path: joined === "." ? "" : joined,
      harnessId: this.harnessId,
      ...(this.sessionId !== undefined ? { sessionId: this.sessionId } : {}),
    });
  }

  override relativeTo(root: FsPath): string | undefined {
    if (
      !(root instanceof PtcSnippetFsPath) ||
      root.harnessId !== this.harnessId ||
      root.sessionId !== this.sessionId
    ) {
      return undefined;
    }
    if (root.path === "") return this.path;
    if (this.path === root.path) return "";
    return this.path.startsWith(`${root.path}/`) ? this.path.slice(root.path.length + 1) : undefined;
  }
}

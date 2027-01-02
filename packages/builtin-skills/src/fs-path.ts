import { posix } from "node:path";
import { FsError, FsInvalidPathError, FsPath } from "@harness/fs";
import { z } from "zod";
import { variant, type VariantConstructor, type VariantProps } from "@harness/variants";

function normalizeSubpath(raw: string): string {
  const trimmed = raw.replaceAll("\\", "/").replace(/^\/+/, "");
  if (trimmed === "") return "";
  const normalized = posix.normalize(trimmed);
  if (normalized === ".") return "";
  if (normalized === ".." || normalized.startsWith("../")) {
    throw new FsError(FsInvalidPathError.create(), "SkillFsPath cannot escape skill://");
  }
  return normalized.replace(/\/+$/, "");
}

@variant("core:builtin-skills:fs-path")
export class SkillFsPath extends FsPath.withFields({
  skill: z.string(),
  path: z.string(),
  scope: z.string().optional(),
}) {

  static override create<T extends SkillFsPath>(
    this: VariantConstructor<T>,
    props?: VariantProps<T>,
  ): T {
    const input = (props ?? {}) as Record<string, unknown>;
    const scope = input.scope;
    if (scope !== undefined && (typeof scope !== "string" || scope === "" || /[/\\]/.test(scope) || scope === "." || scope === "..")) {
      throw new FsError(FsInvalidPathError.create(), `Invalid scope in SkillFsPath: ${String(scope)}`);
    }
    const skill = input.skill ?? "";
    if (typeof skill !== "string" || /[/\\]/.test(skill) || skill === "." || skill === "..") {
      throw new FsError(FsInvalidPathError.create(), `Invalid skill in SkillFsPath: ${String(skill)}`);
    }
    if (input.path !== undefined && typeof input.path !== "string") {
      throw new FsError(FsInvalidPathError.create(), "SkillFsPath path must be a string");
    }
    const path = normalizeSubpath(input.path ?? "");
    if (skill === "" && path !== "") {
      throw new FsError(FsInvalidPathError.create(), "SkillFsPath without skill cannot have path");
    }
    const next: Record<string, unknown> = { ...input, skill, path };
    if (next.harnessId === undefined) delete next.harnessId;
    return super.create(next as never) as unknown as T;
  }

  override get basename(): string {
    return this.path !== "" ? posix.basename(this.path) : this.skill || this.scope || "skills";
  }

  override get display(): string {
    const prefix = this.scope !== undefined ? `skill://${this.scope}` : "skill://";
    if (this.skill === "") return prefix;
    const sep = this.scope !== undefined ? "/" : "";
    return this.path === "" ? `${prefix}${sep}${this.skill}` : `${prefix}${sep}${this.skill}/${this.path}`;
  }

  join(...segments: readonly string[]): SkillFsPath {
    const joined = posix.join(this.skill, this.path, ...segments.map((s) => s.replaceAll("\\", "/")));
    if (joined === "." || joined === "") {
      return SkillFsPath.create({
        skill: "",
        path: "",
        harnessId: this.harnessId,
        ...(this.scope !== undefined ? { scope: this.scope } : {}),
      });
    }
    const norm = normalizeSubpath(joined);
    const slash = norm.indexOf("/");
    return SkillFsPath.create({
      skill: slash >= 0 ? norm.slice(0, slash) : norm,
      path: slash >= 0 ? norm.slice(slash + 1) : "",
      harnessId: this.harnessId,
      ...(this.scope !== undefined ? { scope: this.scope } : {}),
    });
  }

  override relativeTo(root: FsPath): string | undefined {
    if (!(root instanceof SkillFsPath) || root.harnessId !== this.harnessId || root.scope !== this.scope) return undefined;
    if (root.skill === "") {
      return this.skill === "" ? "" : this.path === "" ? this.skill : `${this.skill}/${this.path}`;
    }
    if (root.skill !== this.skill) return undefined;
    if (root.path === "") return this.path;
    if (this.path === root.path) return "";
    return this.path.startsWith(`${root.path}/`) ? this.path.slice(root.path.length + 1) : undefined;
  }
}

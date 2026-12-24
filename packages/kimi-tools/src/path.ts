import { homedir } from "node:os";
import { basename, isAbsolute, resolve } from "node:path";
import { CwdService } from "@harness/cwd";
import { inject, optionalInject } from "@harness/di";
import { ExecutorTarget, resolveToolPath as resolveExecutorToolPath } from "@harness/executor-manager";
import { FsService, OsFsPath, type FsExecutorId } from "@harness/fs";
import { HarnessIdentityService } from "@harness/harness-identity";

const SENSITIVE_BASENAMES = new Set([".env", "id_rsa", "id_ed25519", "id_ecdsa", "credentials"]);
const SENSITIVE_PATH_SUFFIXES = [
  [".aws", "credentials"],
  [".gcp", "credentials"],
] as const;
const ENV_PREFIX = ".env.";
const ENV_EXEMPTIONS = new Set([".env.example", ".env.sample", ".env.template"]);
const SENSITIVE_BASENAME_PREFIXES = ["id_rsa", "id_ed25519", "id_ecdsa", "credentials"];
const PUBLIC_KEY_BASENAMES = new Set(["id_rsa.pub", "id_ed25519.pub", "id_ecdsa.pub"]);
const SENSITIVE_DOT_VARIANT_SUFFIXES = new Set([
  ".bak",
  ".backup",
  ".copy",
  ".disabled",
  ".key",
  ".old",
  ".orig",
  ".pem",
  ".save",
  ".tmp",
]);

/** Matches Kimi Code: dedicated file tools reject reading/writing credential files; Bash is unrestricted. */
export function isSensitiveFile(path: string): boolean {
  const name = basename(path);
  const comparableName = name.toLowerCase();
  const comparablePath = path.toLowerCase();

  if (ENV_EXEMPTIONS.has(comparableName)) return false;
  if (PUBLIC_KEY_BASENAMES.has(comparableName)) return false;
  if (SENSITIVE_BASENAMES.has(comparableName)) return true;
  if (comparableName.startsWith(ENV_PREFIX)) return true;

  for (const prefix of SENSITIVE_BASENAME_PREFIXES) {
    if (comparableName === prefix) return true;
    if (comparableName.length <= prefix.length || !comparableName.startsWith(prefix)) continue;
    const suffix = comparableName.slice(prefix.length);
    const next = suffix[0];
    if (next === "-" || next === "_") return true;
    if (next === "." && SENSITIVE_DOT_VARIANT_SUFFIXES.has(suffix)) return true;
  }

  for (const parts of SENSITIVE_PATH_SUFFIXES) {
    const comparableSuffix = parts.join("/");
    if (comparablePath.endsWith(`/${comparableSuffix}`)) return true;
    if (comparablePath.includes(`/${comparableSuffix}/`)) return true;
  }

  return false;
}

export type ToolPathOperation = "read" | "write" | "search";

export type ToolPathResolver = (path: string, operation?: ToolPathOperation) => string;
export type ToolOsPathResolver = (path: string, operation?: ToolPathOperation) => OsFsPath;

function toForwardSlashes(path: string): string {
  return path.replaceAll("\\", "/");
}

function isWithinDirectory(candidate: string, base: string): boolean {
  const normalizedBase = toForwardSlashes(resolve(base));
  const normalizedCandidate = toForwardSlashes(candidate);
  return (
    normalizedCandidate === normalizedBase || normalizedCandidate.startsWith(`${normalizedBase}/`)
  );
}

function expandUserPath(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/") || path.startsWith("~\\")) return resolve(homedir(), path.slice(2));
  return path;
}

const OUTSIDE_VERBS: Readonly<Record<ToolPathOperation, string>> = {
  read: "read a file",
  write: "write or edit a file",
  search: "search",
};

/** Must be called during tool registration (no DI context at execution time); the returned function is safe to use in execute. */
export function createToolPathResolver(cwdService: CwdService): ToolPathResolver {
  const workspace = cwdService.cwd;
  return (path, operation = "read") => {
    if (path.length === 0) throw new Error("Path cannot be empty");
    const expanded = expandUserPath(path);
    const resolved = cwdService.resolve(expanded);
    if (isAbsolute(expanded) || isWithinDirectory(resolved, workspace)) return resolved;
    throw new Error(
      `"${path}" is not an absolute path. You must provide an absolute path to ${OUTSIDE_VERBS[operation]} outside the working directory.`,
    );
  };
}

export function createToolOsPathResolver(cwd: OsFsPath): ToolOsPathResolver {
  return (path, operation = "read") => {
    if (path.length === 0) throw new Error("Path cannot be empty");
    let expanded = path;
    if (cwd.executorId === undefined && (path === "~" || path.startsWith("~/") || path.startsWith("~\\"))) {
      expanded = path === "~" ? homedir() : resolve(homedir(), path.slice(2));
    }
    const resolved = resolveExecutorToolPath(expanded, cwd);
    if (!resolved) {
      throw new Error(`Invalid path: ${path}`);
    }
    const isAbs =
      expanded.startsWith("/") || /^[A-Za-z]:[\\/]/.test(expanded) || expanded.startsWith("\\\\");
    if (isAbs || resolved.isWithin(cwd)) return resolved;
    throw new Error(
      `"${path}" is not an absolute path. You must provide an absolute path to ${OUTSIDE_VERBS[operation]} outside the working directory.`,
    );
  };
}

export function useKimiFsTarget() {
  const fs = inject(FsService);
  const harnessId = inject(HarnessIdentityService).id;
  const target = optionalInject(ExecutorTarget);
  const cwd = target ? target.cwd : inject(CwdService).cwd;
  const cwdPath = OsFsPath.create({
    harnessId,
    ...(target && target.executorId !== "local"
      ? { executorId: target.executorId as FsExecutorId }
      : {}),
    path: cwd,
  });
  return { fs, cwdPath, resolvePath: createToolOsPathResolver(cwdPath) };
}

/** Pure function variant for callers that already hold the working directory. */
export function resolveToolPath(cwd: string, path: string): string {
  return isAbsolute(path) ? path : resolve(cwd, path);
}

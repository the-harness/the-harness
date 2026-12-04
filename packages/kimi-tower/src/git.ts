import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

export interface GitCommandResult {
  readonly ok: boolean;
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export function runGit(cwd: string, args: readonly string[]): Promise<GitCommandResult> {
  return new Promise((resolveResult) => {
    const child = spawn("git", [...args], {
      cwd,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.once("error", (err) => {
      resolveResult({ ok: false, code: null, stdout, stderr: err.message });
    });
    child.once("close", (code) => {
      resolveResult({
        ok: code === 0,
        code,
        stdout: stdout.trimEnd(),
        stderr: stderr.trimEnd(),
      });
    });
  });
}

export async function resolveRepoRoot(cwd: string): Promise<string> {
  const res = await runGit(cwd, ["rev-parse", "--show-toplevel"]);
  return res.ok && res.stdout.trim().length > 0 ? resolve(res.stdout.trim()) : resolve(cwd);
}

export async function isGitRepo(cwd: string): Promise<boolean> {
  const res = await runGit(cwd, ["rev-parse", "--is-inside-work-tree"]);
  return res.ok && res.stdout.trim() === "true";
}

export async function currentBranch(cwd: string): Promise<string | undefined> {
  const res = await runGit(cwd, ["symbolic-ref", "--short", "HEAD"]);
  return res.ok && res.stdout.trim().length > 0 ? res.stdout.trim() : undefined;
}

export async function branchExists(cwd: string, branch: string): Promise<boolean> {
  const res = await runGit(cwd, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]);
  return res.ok;
}

export async function revParse(cwd: string, ref: string): Promise<string | undefined> {
  const res = await runGit(cwd, ["rev-parse", "--verify", ref]);
  return res.ok && res.stdout.trim().length > 0 ? res.stdout.trim() : undefined;
}

export async function isAncestor(
  cwd: string,
  ancestor: string,
  descendant: string,
): Promise<boolean> {
  const res = await runGit(cwd, ["merge-base", "--is-ancestor", ancestor, descendant]);
  return res.ok;
}

export async function dirtyFiles(cwd: string): Promise<string[]> {
  const res = await runGit(cwd, ["status", "--porcelain"]);
  if (!res.ok || res.stdout.length === 0) return [];
  const files: string[] = [];
  for (const line of res.stdout.split("\n")) {
    if (line.length < 4) continue;
    const raw = line.slice(3).trim();
    const arrow = raw.indexOf(" -> ");
    const path = arrow >= 0 ? raw.slice(arrow + 4) : raw;
    if (path.startsWith(".tower/")) continue;
    files.push(path.replace(/^"(.*)"$/, "$1"));
  }
  return files;
}

export async function changedFilesBetween(
  cwd: string,
  fromRef: string,
  toRef: string,
): Promise<string[]> {
  const res = await runGit(cwd, ["diff", "--name-only", `${fromRef}..${toRef}`]);
  if (!res.ok || res.stdout.length === 0) return [];
  return res.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export async function fileExistsAtRef(
  cwd: string,
  ref: string,
  filePath: string,
): Promise<boolean> {
  const res = await runGit(cwd, ["cat-file", "-e", `${ref}:${filePath}`]);
  return res.ok;
}

export async function createWipSnapshotOnBranch(
  repoRoot: string,
  baseBranch: string,
  targetBranch: string,
): Promise<{ readonly spawnBase?: string }> {
  const dirty = await dirtyFiles(repoRoot);
  if (dirty.length === 0) {
    const createRes = await runGit(repoRoot, ["branch", targetBranch, baseBranch]);
    if (!createRes.ok) {
      throw new Error(`Failed to create branch "${targetBranch}": ${createRes.stderr}`);
    }
    return {};
  }

  // Capture checkout WIP onto targetBranch without touching the main checkout's index/HEAD.
  const checkedOut = await currentBranch(repoRoot);
  if (checkedOut !== baseBranch) {
    throw new Error(
      `Cannot snapshot uncommitted changes: main checkout is on "${checkedOut ?? "detached HEAD"}", expected "${baseBranch}".`,
    );
  }
  const baseCommit = await revParse(repoRoot, baseBranch);
  if (!baseCommit) {
    throw new Error(`Base branch "${baseBranch}" does not exist.`);
  }
  const tmpIndex = resolve(repoRoot, ".tower", `.wip-index-${Date.now()}`);
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_INDEX_FILE: tmpIndex };
  const runWithIndex = (args: readonly string[]) =>
    new Promise<GitCommandResult>((resolveResult) => {
      const child = spawn("git", [...args], { cwd: repoRoot, env, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (c: string) => {
        stdout += c;
      });
      child.stderr.on("data", (c: string) => {
        stderr += c;
      });
      child.once("close", (code) =>
        resolveResult({ ok: code === 0, code, stdout: stdout.trimEnd(), stderr: stderr.trimEnd() }),
      );
    });

  await runWithIndex(["read-tree", baseCommit]);
  await runWithIndex(["add", "-A", "--", "."]);
  // Exclude .tower/ from WIP snapshot.
  await runWithIndex(["rm", "-rf", "--cached", "--ignore-unmatch", ".tower"]);
  const treeRes = await runWithIndex(["write-tree"]);
  try {
    const { unlinkSync } = await import("node:fs");
    if (existsSync(tmpIndex)) unlinkSync(tmpIndex);
  } catch {}

  if (!treeRes.ok) {
    throw new Error(`Failed to snapshot WIP tree: ${treeRes.stderr}`);
  }
  const commitRes = await runGit(repoRoot, [
    "commit-tree",
    treeRes.stdout.trim(),
    "-p",
    baseCommit,
    "-m",
    "tower: spawn-time WIP snapshot",
  ]);
  if (!commitRes.ok) {
    throw new Error(`Failed to commit WIP snapshot: ${commitRes.stderr}`);
  }
  const snapshotSha = commitRes.stdout.trim();
  const branchRes = await runGit(repoRoot, ["branch", targetBranch, snapshotSha]);
  if (!branchRes.ok) {
    throw new Error(`Failed to create branch "${targetBranch}": ${branchRes.stderr}`);
  }
  return { spawnBase: snapshotSha };
}

export async function ensureWorktree(
  repoRoot: string,
  worktreePath: string,
  branch: string,
): Promise<void> {
  if (existsSync(worktreePath)) return;
  const res = await runGit(repoRoot, ["worktree", "add", worktreePath, branch]);
  if (!res.ok) {
    throw new Error(`Failed to create worktree "${worktreePath}" on "${branch}": ${res.stderr}`);
  }
}

export async function removeWorktree(
  repoRoot: string,
  worktreePath: string,
  force: boolean,
): Promise<void> {
  const args = force
    ? ["worktree", "remove", "--force", worktreePath]
    : ["worktree", "remove", worktreePath];
  const res = await runGit(repoRoot, args);
  if (!res.ok) {
    throw new Error(`Failed to remove worktree "${worktreePath}": ${res.stderr}`);
  }
}

export async function listWorktrees(repoRoot: string): Promise<Set<string>> {
  const res = await runGit(repoRoot, ["worktree", "list", "--porcelain"]);
  const paths = new Set<string>();
  if (!res.ok) return paths;
  for (const line of res.stdout.split("\n")) {
    if (line.startsWith("worktree ")) {
      paths.add(resolve(line.slice("worktree ".length).trim()));
    }
  }
  return paths;
}

export async function rebaseWorktreeOnto(
  worktreePath: string,
  baseBranch: string,
): Promise<
  | { readonly ok: true; readonly fromCommit: string; readonly toCommit: string }
  | { readonly ok: false; readonly isConflict: boolean; readonly conflictFiles: readonly string[]; readonly error: string }
> {
  const dirty = await dirtyFiles(worktreePath);
  if (dirty.length > 0) {
    return {
      ok: false,
      isConflict: false,
      conflictFiles: [],
      error: `Worktree "${worktreePath}" has uncommitted changes: ${dirty.slice(0, 5).join(", ")}`,
    };
  }
  const fromCommit = (await revParse(worktreePath, "HEAD")) ?? "";
  const res = await runGit(worktreePath, ["rebase", baseBranch]);
  if (res.ok) {
    const toCommit = (await revParse(worktreePath, "HEAD")) ?? fromCommit;
    return { ok: true, fromCommit, toCommit };
  }
  const conflictsRes = await runGit(worktreePath, ["diff", "--name-only", "--diff-filter=U"]);
  const conflictFiles = conflictsRes.ok
    ? conflictsRes.stdout.split("\n").map((l) => l.trim()).filter(Boolean)
    : [];
  if (conflictFiles.length > 0 || /conflict/i.test(res.stderr + res.stdout)) {
    await runGit(worktreePath, ["rebase", "--abort"]);
    return {
      ok: false,
      isConflict: true,
      conflictFiles,
      error: res.stderr || res.stdout || "Rebase conflicted",
    };
  }
  await runGit(worktreePath, ["rebase", "--abort"]);
  return {
    ok: false,
    isConflict: false,
    conflictFiles: [],
    error: res.stderr || res.stdout || "Rebase failed",
  };
}

export async function mergeBranchNoFf(
  repoRoot: string,
  branch: string,
  message: string,
): Promise<{ readonly ok: true; readonly commit: string } | { readonly ok: false; readonly error: string }> {
  const res = await runGit(repoRoot, ["merge", "--no-ff", "-m", message, branch]);
  if (res.ok) {
    const commit = (await revParse(repoRoot, "HEAD")) ?? "";
    return { ok: true, commit };
  }
  await runGit(repoRoot, ["merge", "--abort"]);
  return {
    ok: false,
    error: res.stderr || res.stdout || `Merge failed for branch "${branch}"`,
  };
}

export async function listConflictingBranches(
  repoRoot: string,
  baseBranch: string,
  branches: readonly string[],
): Promise<string[]> {
  const conflicting: string[] = [];
  for (const branch of branches) {
    if (!(await branchExists(repoRoot, branch))) continue;
    const res = await runGit(repoRoot, ["merge-tree", "--write-tree", baseBranch, branch]);
    if (!res.ok) conflicting.push(branch);
  }
  return conflicting;
}

import { spawn } from "node:child_process";

const GIT_TIMEOUT_MS = 5_000;
const MAX_DIRTY_FILES = 20;
const MAX_COMMIT_LINE_LENGTH = 200;

const ALLOWED_HOSTS = new Set([
  "github.com",
  "gitlab.com",
  "gitee.com",
  "bitbucket.org",
  "codeberg.org",
  "git.sr.ht",
]);

interface GitResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

function runGit(cwd: string, args: readonly string[]): Promise<GitResult> {
  return new Promise((resolve) => {
    const child = spawn("git", [...args], {
      cwd,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      resolve({ ok: false, stdout, stderr });
    }, GIT_TIMEOUT_MS);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.once("error", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: false, stdout, stderr });
    });
    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: code === 0, stdout: stdout.trimEnd(), stderr: stderr.trimEnd() });
    });
  });
}

function isNotARepo(stderr: string): boolean {
  return /not a git repository/i.test(stderr);
}

function sanitizeRemoteUrl(remoteUrl: string): string | null {
  for (const host of ALLOWED_HOSTS) {
    if (remoteUrl.startsWith(`git@${host}:`)) return remoteUrl;
  }
  try {
    const parsed = new URL(remoteUrl);
    if (ALLOWED_HOSTS.has(parsed.hostname)) {
      const port = parsed.port ? `:${parsed.port}` : "";
      return `https://${parsed.hostname}${port}${parsed.pathname}`;
    }
  } catch {
    return null;
  }
  return null;
}

function parseProjectName(remoteUrl: string): string | null {
  const scp = /^[^/]+@[^/:]+:(.+)$/.exec(remoteUrl);
  const pathPart = scp ? scp[1]! : (() => {
    try {
      return new URL(remoteUrl).pathname.replace(/^\/+/, "");
    } catch {
      return "";
    }
  })();
  const cleaned = pathPart.replace(/\.git$/, "").replace(/\/+$/, "");
  return cleaned.length > 0 ? cleaned : null;
}

/** 收集仓库状态摘要，供 explore 子代理开场定位代码库。 */
export async function collectGitContext(cwd: string): Promise<string> {
  const revParse = await runGit(cwd, ["rev-parse", "--is-inside-work-tree"]);
  if (!revParse.ok) {
    if (isNotARepo(revParse.stderr)) {
      return '<git-context status="unavailable" reason="not-a-repo"/>';
    }
    return "";
  }

  const [remote, branch, status, gitLog] = await Promise.all([
    runGit(cwd, ["remote", "get-url", "origin"]),
    runGit(cwd, ["symbolic-ref", "--short", "HEAD"]),
    runGit(cwd, ["status", "--porcelain"]),
    runGit(cwd, ["log", "-3", "--format=%h %s"]),
  ]);

  const sections: string[] = [`Working directory: ${cwd}`];

  if (remote.ok && remote.stdout.length > 0) {
    const safeUrl = sanitizeRemoteUrl(remote.stdout.trim());
    if (safeUrl) {
      sections.push(`Remote: ${safeUrl}`);
      const project = parseProjectName(safeUrl);
      if (project) sections.push(`Project: ${project}`);
    }
  }

  if (branch.ok && branch.stdout.length > 0) {
    sections.push(`Branch: ${branch.stdout.trim()}`);
  }

  if (status.ok && status.stdout.length > 0) {
    const dirtyLines = status.stdout.split("\n").filter((line) => line.trim().length > 0);
    if (dirtyLines.length > 0) {
      const total = dirtyLines.length;
      const shown = dirtyLines.slice(0, MAX_DIRTY_FILES);
      let body = shown.map((line) => `  ${line}`).join("\n");
      if (total > MAX_DIRTY_FILES) {
        body += `\n  ... and ${String(total - MAX_DIRTY_FILES)} more`;
      }
      sections.push(`Dirty files (${String(total)}):\n${body}`);
    }
  }

  if (gitLog.ok && gitLog.stdout.length > 0) {
    const logLines = gitLog.stdout.split("\n").filter((line) => line.trim().length > 0);
    if (logLines.length > 0) {
      const body = logLines
        .map((line) => `  ${line.slice(0, MAX_COMMIT_LINE_LENGTH)}`)
        .join("\n");
      sections.push(`Recent commits:\n${body}`);
    }
  }

  if (sections.length <= 1) return "";
  return `<git-context>\n${sections.join("\n")}\n</git-context>`;
}

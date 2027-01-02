import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { accessSync, constants } from "node:fs";
import { writeFile } from "node:fs/promises";
import { constants as osConstants, tmpdir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";

const MAX_BASH_LINES = 2000;
const MAX_BASH_BYTES = 50 * 1024;

export interface BashResult {
  readonly exitCode: number;
  readonly output: string;
  readonly truncated: boolean;
  readonly fullOutputPath?: string;
}

export interface RunBashOptions {
  readonly signal: AbortSignal;
  readonly timeoutMs?: number;
  readonly reportOutput?: (delta: string) => void;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

function shellPathExists(path: string): boolean {
  try {
    accessSync(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function resolveShell(command: string): { shell: string; args: string[] } {
  if (process.platform === "win32") {
    return { shell: process.env.ComSpec ?? "cmd.exe", args: ["/d", "/s", "/c", command] };
  }
  return { shell: shellPathExists("/bin/bash") ? "/bin/bash" : "bash", args: ["-c", command] };
}

function terminateShell(child: ChildProcess): void {
  if (process.platform === "win32") {
    child.kill();
    return;
  }
  const { pid } = child;
  if (pid === undefined) return;
  if (process.platform === "darwin") {
    try {
      process.kill(-pid, "SIGSTOP");
    } catch {}
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

function truncateTail(raw: string): { output: string; truncated: boolean } {
  if (
    Buffer.byteLength(raw, "utf8") <= MAX_BASH_BYTES &&
    raw.split("\n").length <= MAX_BASH_LINES
  ) {
    return { output: raw, truncated: false };
  }
  const lines = raw.split("\n");
  const kept: string[] = [];
  let bytes = 0;
  for (let i = lines.length - 1; i >= 0 && kept.length < MAX_BASH_LINES; i--) {
    const line = lines[i]!;
    const lineBytes = Buffer.byteLength(line, "utf8") + (kept.length > 0 ? 1 : 0);
    if (bytes + lineBytes > MAX_BASH_BYTES) {
      if (kept.length === 0) {
        kept.unshift(Buffer.from(line, "utf8").subarray(-MAX_BASH_BYTES).toString("utf8"));
      }
      break;
    }
    kept.unshift(line);
    bytes += lineBytes;
  }
  return { output: kept.join("\n"), truncated: true };
}

export async function runBash(
  command: string,
  cwd: string,
  options: RunBashOptions,
): Promise<BashResult> {
  const { signal, timeoutMs, reportOutput, env } = options;
  signal.throwIfAborted();

  const chunks: Buffer[] = [];
  const decoder = reportOutput ? new StringDecoder("utf8") : undefined;
  let accepting = true;
  const onData = (data: Buffer) => {
    if (!accepting) return;
    chunks.push(data);
    const delta = decoder?.write(data);
    if (delta && !signal.aborted) reportOutput?.(delta);
  };

  let timedOut = false;
  let exitCode = 1;
  try {
    const { shell, args } = resolveShell(command);
    exitCode = await new Promise<number>((resolve, reject) => {
      const child = spawn(shell, args, {
        cwd,
        detached: process.platform !== "win32",
        env: env ? { ...process.env, ...env } : process.env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });

      const timer =
        timeoutMs !== undefined
          ? setTimeout(() => {
              timedOut = true;
              terminateShell(child);
            }, timeoutMs)
          : undefined;

      const onAbort = () => terminateShell(child);
      signal.addEventListener("abort", onAbort, { once: true });
      const cleanup = () => {
        if (timer !== undefined) clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
      };

      child.stdout?.on("data", onData);
      child.stderr?.on("data", onData);
      child.on("error", (err) => {
        cleanup();
        reject(err);
      });
      child.on("close", (code, sig) => {
        cleanup();
        resolve(code ?? (sig ? 128 + (osConstants.signals[sig] ?? 0) : 1));
      });
    });
  } catch (err) {
    if (!signal.aborted) throw err;
  } finally {
    accepting = false;
  }

  if (signal.aborted) {
    throw new Error("Command aborted");
  }
  if (timedOut) {
    throw new Error(`Command timed out after ${timeoutMs}ms`);
  }

  const finalDelta = decoder?.end();
  if (finalDelta) reportOutput?.(finalDelta);

  const rawOutput = Buffer.concat(chunks).toString("utf8");
  const { output, truncated } = truncateTail(rawOutput);
  if (!truncated) {
    return { exitCode, output, truncated: false };
  }

  const fullOutputPath = join(tmpdir(), `the-bash-${randomBytes(8).toString("hex")}.log`);
  await writeFile(fullOutputPath, rawOutput, "utf8");
  return { exitCode, output, truncated: true, fullOutputPath };
}

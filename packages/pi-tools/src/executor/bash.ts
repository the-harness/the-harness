import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { accessSync, constants } from "node:fs";
import { writeFile } from "node:fs/promises";
import { constants as osConstants, tmpdir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { TextBlock } from "@harness/llm";
import { DEFAULT_MAX_BYTES, formatSize, truncateTail } from "../truncate.ts";

export function appendBashStatus(text: string, status: string): string {
  return text ? `${text}\n\n${status}` : status;
}

export function formatBashResultText(result: LocalBashResult, timeout?: number): string {
  let outputText = result.output || (result.cancelled || result.timedOut ? "" : "(no output)");
  if (result.truncationNotice) outputText = appendBashStatus(outputText, result.truncationNotice);
  if (result.cancelled) throw new Error(appendBashStatus(outputText, "Command aborted"));
  if (result.timedOut) {
    throw new Error(appendBashStatus(outputText, `Command timed out after ${timeout} seconds`));
  }
  if (result.exitCode !== 0) {
    throw new Error(appendBashStatus(outputText, `Command exited with code ${result.exitCode}`));
  }
  return outputText;
}

export interface LocalBashOptions {
  readonly signal: AbortSignal;
  readonly reportOutput?: (delta: string) => void;
  readonly timeout?: number;
  readonly shellPath?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly operations?: {
    exec(
      command: string,
      cwd: string,
      options: {
        readonly onData: (data: Buffer) => void;
        readonly signal: AbortSignal;
        readonly timeout?: number;
      },
    ): Promise<{ exitCode: number | null }>;
  };
}

export interface LocalBashResult {
  readonly output: string;
  readonly exitCode: number | undefined;
  readonly cancelled: boolean;
  readonly timedOut: boolean;
  readonly truncated: boolean;
  readonly fullOutputPath?: string;
  readonly truncationNotice?: string;
}

async function formatBashOutput(rawOutput: string) {
  const truncation = truncateTail(rawOutput);
  const output = truncation.content;
  if (!truncation.truncated) return { output, truncated: false };

  const fullOutputPath = join(tmpdir(), `pi-bash-${randomBytes(8).toString("hex")}.log`);
  await writeFile(fullOutputPath, rawOutput, "utf-8");
  const startLine = truncation.totalLines - truncation.outputLines + 1;
  const endLine = truncation.totalLines;
  let truncationNotice: string;
  if (truncation.lastLinePartial) {
    const lastLineSize = formatSize(Buffer.byteLength(rawOutput.split("\n").pop() ?? "", "utf-8"));
    truncationNotice = `[Showing last ${formatSize(truncation.outputBytes)} of line ${endLine} (line is ${lastLineSize}). Full output: ${fullOutputPath}]`;
  } else if (truncation.truncatedBy === "lines") {
    truncationNotice = `[Showing lines ${startLine}-${endLine} of ${truncation.totalLines}. Full output: ${fullOutputPath}]`;
  } else {
    truncationNotice = `[Showing lines ${startLine}-${endLine} of ${truncation.totalLines} (${formatSize(DEFAULT_MAX_BYTES)} limit). Full output: ${fullOutputPath}]`;
  }
  return { output, truncated: true, fullOutputPath, truncationNotice };
}

function shellPathExists(path: string): boolean {
  try {
    accessSync(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function resolveShell(command: string, customShellPath?: string): { shell: string; args: string[] } {
  if (customShellPath) {
    if (!shellPathExists(customShellPath)) throw new Error(`Custom shell path not found: ${customShellPath}`);
    return { shell: customShellPath, args: ["-c", command] };
  }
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

export async function runLocalBash(
  command: string,
  cwd: string,
  { signal, reportOutput, timeout, shellPath, env, operations }: LocalBashOptions,
): Promise<LocalBashResult> {
  signal.throwIfAborted();
  const chunks: Buffer[] = [];
  const decoder = reportOutput ? new StringDecoder("utf-8") : undefined;
  let acceptingOutput = true;
  const onData = (data: Buffer) => {
    if (!acceptingOutput) return;
    chunks.push(data);
    const delta = decoder?.write(data);
    if (delta && !signal.aborted) reportOutput?.(delta);
  };

  let timedOut = false;
  const local = ({ shell, args }: { shell: string; args: string[] }) =>
    new Promise<number>((resolve, reject) => {
      const child = spawn(shell, args, {
        cwd,
        detached: process.platform !== "win32",
        env: env ? { ...process.env, ...env } : process.env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      const timer =
        timeout !== undefined
          ? setTimeout(() => {
              timedOut = true;
              terminateShell(child);
            }, timeout * 1000)
          : undefined;

      const onAbort = () => terminateShell(child);
      signal.addEventListener("abort", onAbort, { once: true });
      const cleanup = () => {
        if (timer !== undefined) clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
      };

      child.stdout?.on("data", onData);
      child.stderr?.on("data", onData);
      child.on("error", (error) => {
        cleanup();
        reject(error);
      });
      child.on("close", (code, sig) => {
        cleanup();
        resolve(code ?? (sig ? 128 + (osConstants.signals[sig] ?? 0) : 1));
      });
    });

  let code: number | null = null;
  try {
    code = operations
      ? (await operations.exec(command, cwd, { onData, signal, timeout })).exitCode
      : await local(resolveShell(command, shellPath));
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally {
    acceptingOutput = false;
  }

  const cancelled = signal.aborted;
  const finalDelta = decoder?.end();
  if (finalDelta && !cancelled && !timedOut) reportOutput?.(finalDelta);
  const result = await formatBashOutput(Buffer.concat(chunks).toString("utf-8"));
  return {
    ...result,
    exitCode: cancelled || timedOut ? undefined : (code ?? undefined),
    cancelled,
    timedOut,
  };
}

export async function executeBash(
  cwd: string | undefined,
  {
    command,
    timeout,
    env,
  }: { readonly command: string; readonly timeout?: number; readonly env?: Readonly<Record<string, string>> },
  {
    abortSignal: signal,
    reportOutput,
  }: { readonly abortSignal: AbortSignal; readonly reportOutput?: (delta: string) => void },
) {
  const result = await runLocalBash(command, cwd ?? process.cwd(), {
    signal,
    reportOutput,
    timeout,
    env,
  });
  return [TextBlock.create({ text: formatBashResultText(result, timeout) })];
}

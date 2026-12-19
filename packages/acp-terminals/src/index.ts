import { spawn, type ChildProcess } from "node:child_process";
import type {
  CreateTerminalRequest,
  CreateTerminalResponse,
  KillTerminalRequest,
  KillTerminalResponse,
  ReleaseTerminalRequest,
  ReleaseTerminalResponse,
  TerminalExitStatus,
  TerminalOutputRequest,
  TerminalOutputResponse,
  WaitForTerminalExitRequest,
  WaitForTerminalExitResponse,
} from "@agentclientprotocol/sdk";

const DEFAULT_OUTPUT_BYTE_LIMIT = 256 * 1024;

interface ManagedTerminal {
  readonly id: string;
  readonly child: ChildProcess;
  readonly byteLimit: number;
  readonly exitPromise: Promise<TerminalExitStatus>;
  outputBytes: Buffer[];
  totalBytes: number;
  truncated: boolean;
  exitStatus?: TerminalExitStatus;
  released: boolean;
}

export class AcpClientTerminals {
  private readonly terminals = new Map<string, ManagedTerminal>();
  private readonly defaultCwd: string;

  constructor(defaultCwd: string) {
    this.defaultCwd = defaultCwd;
  }

  create(params: CreateTerminalRequest): CreateTerminalResponse {
    const id = crypto.randomUUID();
    const byteLimit =
      params.outputByteLimit != null && params.outputByteLimit > 0
        ? params.outputByteLimit
        : DEFAULT_OUTPUT_BYTE_LIMIT;

    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const item of params.env ?? []) {
      env[item.name] = item.value;
    }

    const child = spawn(params.command, [...(params.args ?? [])], {
      cwd: params.cwd ?? this.defaultCwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let resolveExit!: (status: TerminalExitStatus) => void;
    const exitPromise = new Promise<TerminalExitStatus>((resolve) => {
      resolveExit = resolve;
    });

    const entry: ManagedTerminal = {
      id,
      child,
      byteLimit,
      exitPromise,
      outputBytes: [],
      totalBytes: 0,
      truncated: false,
      released: false,
    };

    const appendChunk = (chunk: Buffer) => {
      if (entry.released) return;
      entry.outputBytes.push(chunk);
      entry.totalBytes += chunk.byteLength;
      while (entry.totalBytes > entry.byteLimit && entry.outputBytes.length > 0) {
        const excess = entry.totalBytes - entry.byteLimit;
        const head = entry.outputBytes[0]!;
        if (head.byteLength <= excess) {
          entry.outputBytes.shift();
          entry.totalBytes -= head.byteLength;
        } else {
          entry.outputBytes[0] = head.subarray(excess);
          entry.totalBytes -= excess;
        }
        entry.truncated = true;
      }
    };

    child.stdout?.on("data", appendChunk);
    child.stderr?.on("data", appendChunk);
    child.on("error", (err) => {
      appendChunk(Buffer.from(`${err.message}\n`, "utf8"));
      const status: TerminalExitStatus = { exitCode: 1, signal: null };
      entry.exitStatus = status;
      resolveExit(status);
    });
    child.on("exit", (code, signal) => {
      const status: TerminalExitStatus = { exitCode: code, signal };
      entry.exitStatus = status;
      resolveExit(status);
    });

    this.terminals.set(id, entry);
    return { terminalId: id };
  }

  output(params: TerminalOutputRequest): TerminalOutputResponse {
    const entry = this.require(params.terminalId);
    const text = Buffer.concat(entry.outputBytes).toString("utf8");
    return {
      output: text,
      truncated: entry.truncated,
      exitStatus: entry.exitStatus,
    };
  }

  async waitForExit(params: WaitForTerminalExitRequest): Promise<WaitForTerminalExitResponse> {
    const entry = this.require(params.terminalId);
    const status = await entry.exitPromise;
    return {
      exitCode: status.exitCode ?? null,
      signal: status.signal ?? null,
    };
  }

  kill(params: KillTerminalRequest): KillTerminalResponse {
    const entry = this.require(params.terminalId);
    if (!entry.exitStatus) {
      entry.child.kill("SIGTERM");
    }
    return {};
  }

  release(params: ReleaseTerminalRequest): ReleaseTerminalResponse {
    const entry = this.terminals.get(params.terminalId);
    if (!entry) return {};
    entry.released = true;
    if (!entry.exitStatus) {
      entry.child.kill("SIGKILL");
    }
    entry.outputBytes = [];
    this.terminals.delete(params.terminalId);
    return {};
  }

  dispose(): void {
    for (const entry of this.terminals.values()) {
      entry.released = true;
      if (!entry.exitStatus) {
        entry.child.kill("SIGKILL");
      }
      entry.outputBytes = [];
    }
    this.terminals.clear();
  }

  private require(terminalId: string): ManagedTerminal {
    const entry = this.terminals.get(terminalId);
    if (!entry) {
      throw new Error(`Unknown ACP terminal: ${terminalId}`);
    }
    return entry;
  }
}

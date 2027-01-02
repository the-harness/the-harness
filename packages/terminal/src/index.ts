import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { SerializeAddon } from "@xterm/addon-serialize";
import xtermHeadless from "@xterm/headless";
import { getCurrentScope, onScopeDispose } from "reactivity";
import type { TerminalEvent } from "./contract.ts";

const { Terminal: HeadlessTerminal } = xtermHeadless;

const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;
const MAX_DIMENSION = 500;
const SCROLLBACK_LINES = 5000;
const MAX_PENDING_SEQUENCE = 64 * 1024;

type ParserState = "ground" | "escape" | "csi" | "osc" | "osc_esc" | "dcs" | "dcs_esc";

function splitIncompleteSequence(input: string): [complete: string, incomplete: string] {
  let state: ParserState = "ground";
  let seqStart = 0;

  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (state === "ground") {
      if (code === 0x1b) {
        state = "escape";
        seqStart = i;
      } else if (code === 0x9b) {
        state = "csi";
        seqStart = i;
      } else if (code === 0x9d) {
        state = "osc";
        seqStart = i;
      } else if (code === 0x90 || code === 0x98 || code === 0x9e || code === 0x9f) {
        state = "dcs";
        seqStart = i;
      }
      continue;
    }

    if (state === "osc_esc" || state === "dcs_esc") {
      if (code === 0x5c) {
        state = "ground";
        continue;
      }
      seqStart = i - 1;
      state = "escape";
    }

    if (state === "escape") {
      if (code === 0x5b) {
        state = "csi";
      } else if (code === 0x5d) {
        state = "osc";
      } else if (code === 0x50 || code === 0x58 || code === 0x5e || code === 0x5f) {
        state = "dcs";
      } else if (code === 0x1b) {
        seqStart = i;
      } else if (code === 0x18 || code === 0x1a || (code >= 0x30 && code <= 0x7e)) {
        state = "ground";
      }
      continue;
    }

    if (state === "csi") {
      if (code === 0x1b) {
        state = "escape";
        seqStart = i;
      } else if (code === 0x18 || code === 0x1a || (code >= 0x40 && code <= 0x7e)) {
        state = "ground";
      }
      continue;
    }

    if (state === "osc") {
      if (code === 0x07 || code === 0x9c || code === 0x18 || code === 0x1a) {
        state = "ground";
      } else if (code === 0x1b) {
        state = "osc_esc";
      }
      continue;
    }

    // dcs / apc / pm / sos
    if (code === 0x9c || code === 0x18 || code === 0x1a) {
      state = "ground";
    } else if (code === 0x1b) {
      state = "dcs_esc";
    }
  }

  if (state === "ground" || input.length - seqStart > MAX_PENDING_SEQUENCE) {
    return [input, ""];
  }
  return [input.slice(0, seqStart), input.slice(seqStart)];
}

export interface TerminalInfo {
  id: string;
  title: string;
  cwd: string;
  pid: number;
  cols: number;
  rows: number;
  exited: boolean;
  exitCode: number | null;
  createdAt: number;
  isInteractedWith: boolean;
}

export interface CreateTerminalOptions {
  cwd?: string;
  shell?: string;
  args?: string[];
  env?: Record<string, string | null | undefined>;
  strictEnv?: boolean;
  cols?: number;
  rows?: number;
  title?: string;
}

export interface TerminalSnapshot {
  info: TerminalInfo;
  data: string;
}

export interface TerminalListener {
  // Extensible interface: consumes PTY output, state changes, and terminal removal events.
  onData: (data: string) => void;
  onExit?: (exitCode: number) => void;
  onClose?: () => void;
  onResize?: (cols: number, rows: number) => void;
  onStateChange?: (state: { isInteractedWith: boolean }) => void;
}

export interface TerminalAttachment {
  snapshot: TerminalSnapshot;
  detach: () => void;
}

interface PtyProcess {
  pid: number;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
  onData(listener: (data: string) => void): { dispose(): void };
  onExit(listener: (event: { exitCode: number }) => void): { dispose(): void };
}

interface NodePtyModule {
  spawn(
    file: string,
    args: string[],
    options: {
      name?: string;
      cols?: number;
      rows?: number;
      cwd?: string;
      env?: Record<string, string | undefined>;
    },
  ): PtyProcess;
}

interface TerminalSession {
  info: TerminalInfo;
  pty: PtyProcess;
  headless: InstanceType<typeof HeadlessTerminal>;
  serializer: SerializeAddon;
  queuedOutput: Set<{ readonly data: string }>;
  pendingSequence: string;
  listeners: Set<{ readonly listener: TerminalListener }>;
  disposables: Array<{ dispose(): void }>;
}

function clampDimension(value: number | undefined, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(MAX_DIMENSION, Math.floor(value)));
}

function defaultShell(): string {
  if (process.platform === "win32") {
    return process.env.COMSPEC || "powershell.exe";
  }
  return process.env.SHELL || "/bin/zsh";
}

function ensureSpawnHelperExecutable(): void {
  if (process.platform === "win32") return;
  try {
    const require = createRequire(import.meta.url);
    const pkgPath = require.resolve("node-pty/package.json");
    const pkgDir = dirname(pkgPath);
    const candidates = [
      join(pkgDir, "prebuilds", `${process.platform}-${process.arch}`, "spawn-helper"),
      join(pkgDir, "build", "Release", "spawn-helper"),
    ];
    for (const candidate of candidates) {
      if (!existsSync(candidate)) continue;
      const stat = statSync(candidate);
      if ((stat.mode & 0o111) === 0) {
        chmodSync(candidate, stat.mode | 0o755);
      }
    }
  } catch {}
}

async function loadNodePty(): Promise<NodePtyModule> {
  const mod = await import("node-pty");
  ensureSpawnHelperExecutable();
  return (mod.default ?? mod) as unknown as NodePtyModule;
}

export class TerminalService {
  private readonly sessions = new Map<string, TerminalSession>();
  private defaultCreation: Promise<TerminalInfo> | undefined;
  private disposed = false;
  private nodePty: Promise<NodePtyModule> | undefined;

  constructor() {
    // Constructed outside DI, the owner calls dispose().
    if (getCurrentScope() !== undefined) onScopeDispose(() => this.dispose());
  }

  list(): TerminalInfo[] {
    return Array.from(this.sessions.values(), (session) => ({ ...session.info }));
  }

  get(id: string): TerminalInfo | undefined {
    const session = this.sessions.get(id);
    return session ? { ...session.info } : undefined;
  }

  ensureDefault(options?: Pick<CreateTerminalOptions, "cwd">): Promise<TerminalInfo> {
    const existing = this.list()[0];
    if (existing) return Promise.resolve(existing);
    return this.defaultCreation ??= this.create(options).finally(() => {
      this.defaultCreation = undefined;
    });
  }

  async create(options: CreateTerminalOptions = {}): Promise<TerminalInfo> {
    const nodePty = await (this.nodePty ??= loadNodePty().catch((error) => {
      this.nodePty = undefined;
      throw error;
    }));
    if (this.disposed) throw new Error("Terminal service is disposed");
    const id = randomUUID();
    const cols = clampDimension(options.cols, DEFAULT_COLS);
    const rows = clampDimension(options.rows, DEFAULT_ROWS);
    const cwd = options.cwd || process.cwd();
    const shell = options.shell || defaultShell();
    const args = options.args ?? (process.platform === "win32" ? [] : ["-l"]);
    const title = options.title || shell.split("/").pop() || "shell";

    const env: Record<string, string | undefined> = options.strictEnv
      ? {}
      : { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor" };
    for (const [name, value] of Object.entries(options.env ?? {})) {
      if (value === null) delete env[name];
      else if (value !== undefined) env[name] = value;
    }

    const pty = nodePty.spawn(shell, args, {
      name: "xterm-256color",
      cols,
      rows,
      cwd,
      env,
    });

    const headless = new HeadlessTerminal({
      cols,
      rows,
      scrollback: SCROLLBACK_LINES,
      allowProposedApi: true,
    });
    const serializer = new SerializeAddon();
    headless.loadAddon(serializer);

    const session: TerminalSession = {
      info: {
        id,
        title,
        cwd,
        pid: pty.pid,
        cols,
        rows,
        exited: false,
        exitCode: null,
        createdAt: Date.now(),
        isInteractedWith: false,
      },
      pty,
      headless,
      serializer,
      queuedOutput: new Set(),
      pendingSequence: "",
      listeners: new Set(),
      disposables: [],
    };

    const enqueueHeadless = (chunk: string): void => {
      if (!chunk.length) return;
      const output = { data: chunk };
      session.queuedOutput.add(output);
      headless.write(chunk, () => session.queuedOutput.delete(output));
    };

    session.disposables.push(
      pty.onData((data) => {
        const [complete, incomplete] = splitIncompleteSequence(session.pendingSequence + data);
        session.pendingSequence = incomplete;
        enqueueHeadless(complete);
        for (const registration of [...session.listeners]) {
          if (session.listeners.has(registration)) registration.listener.onData(data);
        }
      }),
      pty.onExit(({ exitCode }) => {
        enqueueHeadless(session.pendingSequence);
        session.pendingSequence = "";
        session.info.exited = true;
        session.info.exitCode = exitCode;
        for (const { listener } of session.listeners) {
          listener.onExit?.(exitCode);
        }
      }),
    );

    this.sessions.set(id, session);
    return { ...session.info };
  }

  attach(id: string, listener: TerminalListener): TerminalAttachment | undefined {
    const session = this.sessions.get(id);
    if (!session) return undefined;

    let data = session.serializer.serialize();
    for (const output of session.queuedOutput) data += output.data;
    data += session.pendingSequence;
    const snapshot: TerminalSnapshot = {
      info: { ...session.info },
      data,
    };
    const registration = { listener };
    session.listeners.add(registration);

    return {
      snapshot,
      detach: () => {
        session.listeners.delete(registration);
      },
    };
  }

  write(id: string, data: string): void {
    const session = this.sessions.get(id);
    if (!session || session.info.exited || !data.length) return;
    session.pty.write(data);
    if (!session.info.isInteractedWith) {
      session.info.isInteractedWith = true;
      for (const { listener } of session.listeners)
        listener.onStateChange?.({ isInteractedWith: true });
    }
  }

  resize(id: string, cols: number, rows: number): void {
    const session = this.sessions.get(id);
    if (!session || session.info.exited) return;
    const nextCols = clampDimension(cols, session.info.cols);
    const nextRows = clampDimension(rows, session.info.rows);
    if (nextCols === session.info.cols && nextRows === session.info.rows) return;

    session.info.cols = nextCols;
    session.info.rows = nextRows;
    session.pty.resize(nextCols, nextRows);
    session.headless.resize(nextCols, nextRows);

    for (const { listener } of session.listeners) {
      listener.onResize?.(nextCols, nextRows);
    }
  }

  kill(id: string): boolean {
    const session = this.sessions.get(id);
    if (!session) return false;
    this.sessions.delete(id);

    for (const disposable of session.disposables) {
      disposable.dispose();
    }
    if (!session.info.exited) {
      try {
        session.pty.kill();
      } catch {}
    }
    session.queuedOutput.clear();
    session.pendingSequence = "";
    session.headless.dispose();
    const listeners = [...session.listeners];
    session.listeners.clear();
    for (const { listener } of listeners) listener.onClose?.();
    return true;
  }

  dispose(): void {
    this.disposed = true;
    for (const id of Array.from(this.sessions.keys())) {
      this.kill(id);
    }
  }

  async *streamEvents(id: string, signal?: AbortSignal): AsyncGenerator<TerminalEvent> {
    if (signal?.aborted) return;
    const queue: TerminalEvent[] = [];
    let wake: (() => void) | undefined;
    const enqueue = (event: TerminalEvent) => {
      queue.push(event);
      wake?.();
    };
    const attachment = this.attach(id, {
      onData: (data) => enqueue({ type: "data", data }),
      onExit: (exitCode) => enqueue({ type: "exit", exitCode }),
      onResize: (cols, rows) => enqueue({ type: "resize", cols, rows }),
      onStateChange: (state) => enqueue({ type: "state", state }),
      onClose: () => enqueue({ type: "removed" }),
    });
    if (!attachment) {
      yield { type: "missing" };
      return;
    }
    const onAbort = () => wake?.();
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      yield { type: "snapshot", ...attachment.snapshot };
      while (!signal?.aborted) {
        const event = queue.shift();
        if (!event) {
          await new Promise<void>((resolve) => (wake = resolve));
          wake = undefined;
          continue;
        }
        yield event;
        if (event.type === "removed") return;
      }
    } finally {
      signal?.removeEventListener("abort", onAbort);
      attachment.detach();
    }
  }
}

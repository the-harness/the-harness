import { spawn } from "node:child_process";
import {
  TransportClient,
  type RootServerTransport,
  type TransportCallOptions,
  type TransportPayload,
} from "@harness/transport";
import { StdioTransportClient } from "@harness/transport-stdio/client";
import { getCurrentScope, onScopeDispose } from "reactivity";
import { classifySshPrompt, createAskPassServer, type AskPassHandle, type SshPromptKind } from "./askpass.ts";

export { classifySshPrompt, createAskPassServer, type AskPassHandle, type SshPromptKind };

export interface SshAutoBootConfig {
  readonly version: string;
  readonly bundleDir: string;
  readonly files: readonly string[];
  readonly entry?: string;
  readonly remoteDir?: string;
}

export interface SshBootstrapContext {
  readonly host: string;
  readonly port?: number;
  readonly identityFile?: string;
  readonly expectedVersion?: string;
  readonly remoteCommand: string;
  execRemote(
    command: string,
    input?: Buffer | string,
  ): Promise<{ readonly stdout: string; readonly stderr: string }>;
}

export interface SshPromptRequest {
  readonly host: string;
  readonly prompt: string;
  readonly kind: SshPromptKind;
}

export interface SshTransportClientOptions {
  readonly host: string;
  readonly port?: number;
  readonly identityFile?: string;
  readonly sshOptions?: readonly string[];
  readonly remoteCommand?: string;
  readonly expectedVersion?: string;
  readonly bootstrap?: (context: SshBootstrapContext) => Promise<void>;
  readonly resolveBoot?: () => Promise<SshAutoBootConfig>;
  readonly onPrompt?: (request: SshPromptRequest) => Promise<string | undefined>;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly reverseServerTransport?: RootServerTransport;
}

const DEFAULT_SERVER_ALIVE_INTERVAL = 15;
const DEFAULT_SERVER_ALIVE_COUNT_MAX = 3;

export function buildSshArgs(options: SshTransportClientOptions, remoteCommand: string): string[] {
  const args = ["-T"];
  if (!options.onPrompt) {
    args.push("-o", "BatchMode=yes");
  }
  if (options.port !== undefined) {
    args.push("-p", String(options.port));
  }
  if (options.identityFile) {
    args.push("-i", options.identityFile);
  }
  if (options.sshOptions) {
    args.push(...options.sshOptions);
  }
  // OpenSSH uses the first value obtained for each option, so appending defaults lets sshOptions override them.
  args.push(
    "-o",
    `ServerAliveInterval=${DEFAULT_SERVER_ALIVE_INTERVAL}`,
    "-o",
    `ServerAliveCountMax=${DEFAULT_SERVER_ALIVE_COUNT_MAX}`,
  );
  args.push(options.host, remoteCommand);
  return args;
}

function execSsh(
  options: SshTransportClientOptions,
  command: string,
  input?: Buffer | string,
  env?: Readonly<Record<string, string | undefined>>,
): Promise<{ readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("ssh", buildSshArgs(options, command), {
      stdio: [input !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
      env: env ? { ...process.env, ...env } : undefined,
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(
          new Error(
            `SSH command exited with ${code !== null ? `code ${code}` : `signal ${signal}`}: ${stderr.trim() || command}`,
          ),
        );
      }
    });
    if (input !== undefined && child.stdin) {
      child.stdin.end(input);
    }
  });
}

function createTarGzStream(bundleDir: string, files: readonly string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const tar = spawn("tar", ["-czf", "-", "-C", bundleDir, ...files], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks: Buffer[] = [];
    let stderr = "";
    tar.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    tar.stderr.setEncoding("utf8");
    tar.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    tar.once("error", reject);
    tar.once("exit", (code) => {
      if (code === 0) {
        resolve(Buffer.concat(chunks));
      } else {
        reject(new Error(`Failed to archive stdio bundle: ${stderr.trim()}`));
      }
    });
  });
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function buildProbeScript(remoteDir: string): string {
  return [
    `resolve_node() {`,
    `  if command -v node >/dev/null 2>&1; then command -v node; return 0; fi`,
    `  for cand in \\`,
    `    "$HOME/.volta/bin/node" \\`,
    `    "$HOME/.local/share/mise/shims/node" \\`,
    `    "$HOME/.asdf/shims/node" \\`,
    `    "$HOME/.nodenv/shims/node" \\`,
    `    "$HOME/.local/share/fnm/aliases/default/bin/node" \\`,
    `    "$HOME/.fnm/aliases/default/bin/node" \\`,
    `    "$HOME/.local/bin/node" \\`,
    `    "/opt/homebrew/bin/node" \\`,
    `    "/usr/local/bin/node" \\`,
    `    "/usr/bin/node"; do`,
    `    if [ -x "$cand" ]; then echo "$cand"; return 0; fi`,
    `  done`,
    `  NVM_ROOT="\${NVM_DIR:-$HOME/.nvm}"`,
    `  if [ -s "$NVM_ROOT/nvm.sh" ]; then`,
    `    nvm_node=$( (. "$NVM_ROOT/nvm.sh" --no-use >/dev/null 2>&1 && (nvm which current 2>/dev/null || nvm which default 2>/dev/null)) || true )`,
    `    if [ -n "$nvm_node" ] && [ -x "$nvm_node" ]; then echo "$nvm_node"; return 0; fi`,
    `  fi`,
    `  for cand in "$NVM_ROOT/versions/node"/v*/bin/node; do`,
    `    if [ -x "$cand" ]; then last_nvm="$cand"; fi`,
    `  done`,
    `  if [ -n "\${last_nvm:-}" ]; then echo "$last_nvm"; return 0; fi`,
    `  if [ -n "\${SHELL:-}" ] && [ -x "$SHELL" ]; then`,
    `    login_node=$("$SHELL" -lc 'command -v node 2>/dev/null' 2>/dev/null || true)`,
    `    if [ -n "$login_node" ] && [ -x "$login_node" ]; then echo "$login_node"; return 0; fi`,
    `  fi`,
    `  return 1`,
    `}`,
    `NODE_BIN=$(resolve_node || true)`,
    `if [ -z "$NODE_BIN" ]; then echo "HARNESS_MISSING_NODE" >&2; exit 127; fi`,
    `command -v tar >/dev/null 2>&1 || { echo "HARNESS_MISSING_TAR" >&2; exit 126; }`,
    `echo "HARNESS_NODE=$NODE_BIN"`,
    `if [ -f "${remoteDir}/.ready" ]; then echo "HARNESS_READY=1"; else echo "HARNESS_READY=0"; fi`,
  ].join("\n");
}

function buildAutoBootInstallScript(remoteDir: string, version: string): string {
  return [
    `set -eu`,
    `TMP_DIR="\${XDG_RUNTIME_DIR:-/tmp}"`,
    `LOCKFILE="$TMP_DIR/harness_install_${version}.lock"`,
    `if command -v flock >/dev/null 2>&1; then`,
    `  exec 9<>"$LOCKFILE"`,
    `  if flock --help 2>&1 | grep -q -- '-w'; then`,
    `    flock -x -w 30 9`,
    `  else`,
    `    ELAPSED=0`,
    `    while [ "$ELAPSED" -lt 30 ]; do`,
    `      if flock -n -x 9; then break; fi`,
    `      sleep 1`,
    `      ELAPSED=$((ELAPSED + 1))`,
    `    done`,
    `    [ "$ELAPSED" -lt 30 ]`,
    `  fi`,
    `  trap 'flock -u 9 2>/dev/null || true; exec 9>&-' EXIT INT HUP`,
    `fi`,
    `if [ ! -f "${remoteDir}/.ready" ]; then`,
    `  rm -rf "${remoteDir}"`,
    `  mkdir -p "${remoteDir}"`,
    `  if ! tar -xzf - -C "${remoteDir}"; then`,
    `    rm -rf "${remoteDir}"`,
    `    exit 1`,
    `  fi`,
    `  touch "${remoteDir}/.ready"`,
    `fi`,
  ].join("\n");
}

export class SshTransportClient extends TransportClient {
  private readonly options: SshTransportClientOptions;
  private stdio: StdioTransportClient | undefined;
  private stopStdioDisconnect: (() => void) | undefined;
  private askpass: AskPassHandle | undefined;
  private resolvedCommand: string | undefined;
  private connectInFlight: Promise<void> | undefined;
  private disposed = false;
  private readonly listeners = new Set<(error?: string) => void>();

  constructor(options: SshTransportClientOptions) {
    super();
    this.options = options;
    if (getCurrentScope()) {
      onScopeDispose(() => this.dispose());
    }
  }

  private async ensureAskPass(): Promise<Readonly<Record<string, string>> | undefined> {
    if (!this.options.onPrompt) return undefined;
    if (!this.askpass) {
      const onPrompt = this.options.onPrompt;
      this.askpass = await createAskPassServer((prompt) =>
        onPrompt({
          host: this.options.host,
          prompt,
          kind: classifySshPrompt(prompt),
        }),
      );
    }
    return this.askpass.env;
  }

  private async prepareRemoteCommand(
    askpassEnv: Readonly<Record<string, string>> | undefined,
  ): Promise<string> {
    if (this.resolvedCommand) return this.resolvedCommand;

    if (!this.options.remoteCommand && this.options.resolveBoot) {
      const boot = await this.options.resolveBoot();
      const remoteDir = boot.remoteDir ?? `$HOME/.harness/bin/${boot.version}`;
      const entry = boot.entry ?? "stdio.mjs";
      let probeStdout = "";
      try {
        const probe = await execSsh(this.options, buildProbeScript(remoteDir), undefined, askpassEnv);
        probeStdout = probe.stdout;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes("HARNESS_MISSING_NODE")) {
          throw new Error(
            `Could not locate Node.js on ${this.options.host} (checked PATH, nvm, fnm, volta, mise, asdf, nodenv, and standard bin directories)`,
          );
        }
        if (message.includes("HARNESS_MISSING_TAR")) {
          throw new Error(`Remote host ${this.options.host} does not have tar installed`);
        }
        throw err;
      }

      const nodeLine = probeStdout
        .split(/\r?\n/)
        .find((line) => line.startsWith("HARNESS_NODE="));
      const nodeBin = nodeLine?.slice("HARNESS_NODE=".length).trim() || "node";
      const ready = probeStdout.split(/\r?\n/).includes("HARNESS_READY=1");
      if (!ready) {
        const archive = await createTarGzStream(boot.bundleDir, boot.files);
        await execSsh(
          this.options,
          buildAutoBootInstallScript(remoteDir, boot.version),
          archive,
          askpassEnv,
        );
      }

      const nodeDir = nodeBin.includes("/") ? nodeBin.slice(0, nodeBin.lastIndexOf("/")) : "";
      const quotedNode = shellQuote(nodeBin);
      this.resolvedCommand = nodeDir
        ? `PATH=${shellQuote(nodeDir)}:"$PATH" ${quotedNode} "${remoteDir}/${entry}"`
        : `${quotedNode} "${remoteDir}/${entry}"`;
      return this.resolvedCommand;
    }

    const remoteCommand =
      this.options.remoteCommand ??
      (this.options.expectedVersion
        ? `~/.harness/bin/${this.options.expectedVersion}/harness-stdio`
        : "harness-stdio");
    const expected = this.options.expectedVersion;
    if (expected) {
      const probe = await execSsh(
        this.options,
        `${remoteCommand} --version`,
        undefined,
        askpassEnv,
      ).catch(() => null);
      const actual = probe?.stdout.trim();
      if (actual !== expected) {
        if (this.options.bootstrap) {
          await this.options.bootstrap({
            host: this.options.host,
            port: this.options.port,
            identityFile: this.options.identityFile,
            expectedVersion: expected,
            remoteCommand,
            execRemote: (cmd, input) => execSsh(this.options, cmd, input, askpassEnv),
          });
        } else {
          throw new Error(
            `Remote version mismatch on ${this.options.host}: expected ${expected}, got ${actual ?? "missing"}`,
          );
        }
      }
    } else if (this.options.bootstrap) {
      await this.options.bootstrap({
        host: this.options.host,
        port: this.options.port,
        identityFile: this.options.identityFile,
        remoteCommand,
        execRemote: (cmd, input) => execSsh(this.options, cmd, input, askpassEnv),
      });
    }

    this.resolvedCommand = remoteCommand;
    return this.resolvedCommand;
  }

  async connect(): Promise<void> {
    if (this.disposed) throw new Error("SSH transport disposed");
    this.connectInFlight ??= (async () => {
      const askpassEnv = await this.ensureAskPass();
      const command = await this.prepareRemoteCommand(askpassEnv);
      if (this.disposed) throw new Error("SSH transport disposed");

      if (!this.stdio) {
        const env =
          this.options.env || askpassEnv
            ? { ...this.options.env, ...askpassEnv }
            : undefined;
        const stdio = new StdioTransportClient({
          command: "ssh",
          args: buildSshArgs(this.options, command),
          env,
          reverseServerTransport: this.options.reverseServerTransport,
        });
        this.stdio = stdio;
        this.stopStdioDisconnect = stdio.onDisconnect((error) => {
          for (const listener of this.listeners) {
            listener(error);
          }
        });
      }
      await this.stdio.connect();
    })().finally(() => {
      this.connectInFlight = undefined;
    });
    return this.connectInFlight;
  }

  private requireStdio(): StdioTransportClient {
    if (this.disposed) throw new Error("SSH transport disposed");
    if (!this.stdio) throw new Error("SSH transport disconnected");
    return this.stdio;
  }

  override call(route: string, options?: TransportCallOptions): Promise<TransportPayload | void> {
    return this.requireStdio().call(route, options);
  }

  override stream(route: string, options?: TransportCallOptions): AsyncIterable<string | Uint8Array> {
    return this.requireStdio().stream(route, options);
  }

  onDisconnect(listener: (error?: string) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.listeners.clear();
    this.stopStdioDisconnect?.();
    this.stopStdioDisconnect = undefined;
    this.stdio?.dispose();
    this.stdio = undefined;
    void this.askpass?.dispose();
    this.askpass = undefined;
  }
}

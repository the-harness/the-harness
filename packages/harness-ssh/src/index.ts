import { spawn } from "node:child_process";
import type { HarnessMetadata, HarnessRegistration } from "@harness/gateway";
import { StdioHarnessService } from "@harness/harness-stdio";
import type { RootServerTransport, TransportClient } from "@harness/transport";
import { classifySshPrompt, createAskPassServer, type AskPassHandle } from "./askpass.ts";

export {
  AddSshHarnessInputSchema,
  SshConfigHostSchema,
  SshHarnessRpcContract,
  SshHarnessStreamContract,
  SshPromptSchema,
  type AddSshHarnessInput,
  type SshConfigHost,
  type SshPrompt,
} from "./contract.ts";
export {
  DuplicateHarnessIdentityError,
  HARNESS_IDENTITY_MISMATCH,
  SshHarnessesService,
  type UseSshHarnessesOptions,
} from "./service.ts";
export { addSshConfigHost, listSshConfigHosts } from "./ssh-config.ts";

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

export interface SshAutoBootConfig {
  readonly version: string;
  readonly bundleDir: string;
  readonly files: readonly string[];
  readonly entry?: string;
  readonly installCommand?: string;
}

export interface SshPromptRequest {
  readonly harnessId: string;
  readonly host: string;
  readonly prompt: string;
  readonly kind: "password" | "host-key";
}

export interface SshHarnessOptions {
  readonly meta: HarnessMetadata;
  readonly host: string;
  readonly port?: number;
  readonly identityFile?: string;
  readonly sshOptions?: readonly string[];
  readonly remoteCommand?: string;
  readonly expectedVersion?: string;
  readonly bootstrap?: (context: SshBootstrapContext) => Promise<void>;
  readonly resolveBoot?: () => Promise<SshAutoBootConfig>;
  readonly onPrompt?: (request: SshPromptRequest) => Promise<string | undefined>;
  readonly reverseServerTransport?: RootServerTransport;
  readonly verifyConnection?: (client: TransportClient) => Promise<void>;
}

function buildSshArgs(options: SshHarnessOptions, remoteCommand: string): string[] {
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
  args.push(options.host, remoteCommand);
  return args;
}

function execSsh(
  options: SshHarnessOptions,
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

function buildProbeScript(remoteDir: string, expectedVersion: string): string {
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
    `resolve_harness_cli() {`,
    `  for cand in "$HOME/.harness/bin/harness" "$HOME/.local/bin/harness"; do`,
    `    if [ -x "$cand" ]; then echo "$cand"; return 0; fi`,
    `  done`,
    `  if command -v harness >/dev/null 2>&1; then command -v harness; return 0; fi`,
    `  return 1`,
    `}`,
    `HARNESS_CLI=$(resolve_harness_cli || true)`,
    `if [ -n "$HARNESS_CLI" ]; then`,
    `  CLI_VER=$("$HARNESS_CLI" --version 2>/dev/null || true)`,
    `  if [ "$CLI_VER" = ${shellQuote(expectedVersion)} ]; then`,
    `    echo "HARNESS_CLI=$HARNESS_CLI"`,
    `    exit 0`,
    `  fi`,
    `fi`,
    `NODE_BIN=$(resolve_node || true)`,
    `if [ -z "$NODE_BIN" ]; then echo "HARNESS_MISSING_NODE" >&2; exit 127; fi`,
    `command -v tar >/dev/null 2>&1 || { echo "HARNESS_MISSING_TAR" >&2; exit 126; }`,
    `echo "HARNESS_NODE=$NODE_BIN"`,
    `if [ -f "${remoteDir}/.ready" ]; then`,
    `  echo "HARNESS_READY=1"`,
    `  if [ -f "${remoteDir}/node_modules/.bin/harness" ]; then`,
    `    echo "HARNESS_ENTRY=node_modules/.bin/harness"`,
    `  elif [ -f "${remoteDir}/cli.mjs" ]; then`,
    `    echo "HARNESS_ENTRY=cli.mjs"`,
    `  fi`,
    `else`,
    `  echo "HARNESS_READY=0"`,
    `fi`,
  ].join("\n");
}

function buildSweepOldVersionsScript(versionsRoot: string, keepVersion: string): string {
  const isDev = keepVersion.startsWith("dev-");
  return [
    `for dir in "${versionsRoot}"/*; do`,
    `  [ -d "$dir" ] || continue`,
    `  name=$(basename "$dir")`,
    `  [ "$name" = ${shellQuote(keepVersion)} ] && continue`,
    ...(isDev ? [`  case "$name" in dev-*) ;; *) continue ;; esac`] : []),
    `  if [ -L "$HOME/.harness/current" ]; then`,
    `    cur=$(readlink "$HOME/.harness/current" 2>/dev/null || true)`,
    `    case "$cur" in *"/$name"|"$name") continue ;; esac`,
    `  fi`,
    `  busy=0`,
    `  if [ -d "$dir/.pids" ]; then`,
    `    for pidfile in "$dir/.pids"/*; do`,
    `      [ -f "$pidfile" ] || continue`,
    `      pid=$(basename "$pidfile")`,
    `      if kill -0 "$pid" 2>/dev/null; then`,
    `        busy=1`,
    `        break`,
    `      fi`,
    `    done`,
    `  fi`,
    `  if [ "$busy" -eq 0 ]; then rm -rf "$dir"; fi`,
    `done`,
  ].join("\n");
}

function buildAutoBootInstallScript(
  versionsRoot: string,
  remoteDir: string,
  version: string,
): string {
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
    buildSweepOldVersionsScript(versionsRoot, version),
  ].join("\n");
}

function buildRemoteInstallCommandScript(
  versionsRoot: string,
  remoteDir: string,
  version: string,
  installCommand: string,
): string {
  return [
    `set -eu`,
    `if [ ! -f "${remoteDir}/.ready" ]; then`,
    `  rm -rf "${remoteDir}"`,
    `  mkdir -p "${remoteDir}"`,
    `  HARNESS_INSTALL_DIR="${remoteDir}" HARNESS_VERSION=${shellQuote(version)} sh -c ${shellQuote(installCommand)}`,
    `  touch "${remoteDir}/.ready"`,
    `  mkdir -p "$HOME/.harness/bin"`,
    `  ln -sfn "${remoteDir}" "$HOME/.harness/current"`,
    `  if [ -x "${remoteDir}/node_modules/.bin/harness" ]; then`,
    `    ln -sfn "${remoteDir}/node_modules/.bin/harness" "$HOME/.harness/bin/harness"`,
    `  elif [ -x "${remoteDir}/bin/harness" ]; then`,
    `    ln -sfn "${remoteDir}/bin/harness" "$HOME/.harness/bin/harness"`,
    `  fi`,
    `fi`,
    buildSweepOldVersionsScript(versionsRoot, version),
  ].join("\n");
}

export class SshHarnessService {
  readonly meta: HarnessMetadata;
  private readonly options: SshHarnessOptions;
  private stdio: StdioHarnessService | undefined;
  private askpass: AskPassHandle | undefined;
  private disposed = false;
  private resolvedCommand: string | undefined;
  private prepareInFlight: Promise<void> | undefined;
  private readonly disconnectListeners = new Set<(error?: string) => void>();
  private stopStdioDisconnect: (() => void) | undefined;

  constructor(options: SshHarnessOptions) {
    this.options = options;
    this.meta = options.meta;
  }

  private async ensureAskPass(): Promise<Readonly<Record<string, string>> | undefined> {
    if (!this.options.onPrompt) return undefined;
    if (!this.askpass) {
      const onPrompt = this.options.onPrompt;
      this.askpass = await createAskPassServer((prompt) =>
        onPrompt({
          harnessId: this.meta.harnessId,
          host: this.options.host,
          prompt,
          kind: classifySshPrompt(prompt),
        }),
      );
    }
    return this.askpass.env;
  }

  private async ensurePrepared(): Promise<void> {
    if (this.resolvedCommand && this.stdio) return;
    this.prepareInFlight ??= (async () => {
      const askpassEnv = await this.ensureAskPass();
      if (!this.options.remoteCommand && this.options.resolveBoot) {
        const boot = await this.options.resolveBoot();
        const versionsRoot = `$HOME/.harness/versions`;
        const remoteDir = `${versionsRoot}/${boot.version}`;
        const entry = boot.entry ?? "stdio.mjs";
        let probeStdout = "";
        try {
          const probe = await execSsh(
            this.options,
            buildProbeScript(remoteDir, boot.version),
            undefined,
            askpassEnv,
          );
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
        const lines = probeStdout.split(/\r?\n/);
        const cliLine = lines.find((line) => line.startsWith("HARNESS_CLI="));
        if (cliLine) {
          const cliBin = cliLine.slice("HARNESS_CLI=".length).trim();
          this.resolvedCommand = `${shellQuote(cliBin)} stdio`;
        } else {
          const nodeLine = lines.find((line) => line.startsWith("HARNESS_NODE="));
          const nodeBin = nodeLine?.slice("HARNESS_NODE=".length).trim() || "node";
          const ready = lines.includes("HARNESS_READY=1");
          let resolvedEntry = entry;
          const entryLine = lines.find((line) => line.startsWith("HARNESS_ENTRY="));
          if (entryLine) {
            resolvedEntry = entryLine.slice("HARNESS_ENTRY=".length).trim() || entry;
          }
          if (!ready) {
            let installed = false;
            if (boot.installCommand && !boot.version.startsWith("dev-")) {
              try {
                await execSsh(
                  this.options,
                  buildRemoteInstallCommandScript(
                    versionsRoot,
                    remoteDir,
                    boot.version,
                    boot.installCommand,
                  ),
                  undefined,
                  askpassEnv,
                );
                installed = true;
              } catch {
                // Fall back to uploading the stdio bundle when remote install is unavailable (e.g. offline host).
              }
            }
            if (!installed) {
              const archive = await createTarGzStream(boot.bundleDir, boot.files);
              await execSsh(
                this.options,
                buildAutoBootInstallScript(versionsRoot, remoteDir, boot.version),
                archive,
                askpassEnv,
              );
            }
          }
          const nodeDir = nodeBin.includes("/") ? nodeBin.slice(0, nodeBin.lastIndexOf("/")) : "";
          const quotedNode = shellQuote(nodeBin);
          const prefix = nodeDir ? `PATH=${shellQuote(nodeDir)}:"$PATH" ` : "";
          if (resolvedEntry === "node_modules/.bin/harness") {
            this.resolvedCommand = `${prefix}"${remoteDir}/${resolvedEntry}" stdio`;
          } else if (resolvedEntry === "cli.mjs") {
            this.resolvedCommand = `${prefix}${quotedNode} "${remoteDir}/${resolvedEntry}" stdio`;
          } else {
            this.resolvedCommand = `${prefix}${quotedNode} "${remoteDir}/${resolvedEntry}"`;
          }
        }
      } else {
        const remoteCommand =
          this.options.remoteCommand ??
          (this.options.expectedVersion
            ? `~/.harness/versions/${this.options.expectedVersion}/bin/harness stdio`
            : "~/.harness/bin/harness stdio");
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
                `Remote harness version mismatch on ${this.options.host}: expected ${expected}, got ${actual ?? "missing"}`,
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
      }

      if (!this.disposed) {
        this.stdio = new StdioHarnessService({
          meta: this.meta,
          command: "ssh",
          args: buildSshArgs(this.options, this.resolvedCommand),
          env: askpassEnv ? { ...process.env, ...askpassEnv } : undefined,
          reverseServerTransport: this.options.reverseServerTransport,
          verifyConnection: this.options.verifyConnection,
        });
        this.stopStdioDisconnect = this.stdio.onDisconnect((error) => {
          for (const listener of this.disconnectListeners) {
            listener(error);
          }
        });
      }
    })().finally(() => {
      this.prepareInFlight = undefined;
    });
    await this.prepareInFlight;
  }

  async resolveRuntime(): Promise<TransportClient> {
    await this.ensurePrepared();
    if (this.disposed || !this.stdio) {
      throw new Error(`SSH harness '${this.meta.harnessId}' is disposed`);
    }
    return this.stdio.resolveRuntime();
  }

  onDisconnect(listener: (error?: string) => void): () => void {
    this.disconnectListeners.add(listener);
    return () => {
      this.disconnectListeners.delete(listener);
    };
  }

  toRegistration(): HarnessRegistration {
    return {
      meta: this.meta,
      resolveRuntime: () => this.resolveRuntime(),
      onDisconnect: (listener) => this.onDisconnect(listener),
      dispose: () => this.dispose(),
    };
  }

  dispose(): void {
    this.disposed = true;
    this.stopStdioDisconnect?.();
    this.stopStdioDisconnect = undefined;
    this.disconnectListeners.clear();
    this.stdio?.dispose();
    const askpass = this.askpass;
    this.askpass = undefined;
    void askpass?.dispose();
  }
}

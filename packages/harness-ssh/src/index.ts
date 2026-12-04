import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { inject, CurrentScope } from "@harness/di";
import type { HarnessMetadata, HarnessRegistration, HarnessRegistry } from "@harness/gateway";
import { StdioHarnessService } from "@harness/harness-stdio";
import { RpcServerService } from "@harness/rpc";
import { SqliteService } from "@harness/sqlite";
import { StreamServerService } from "@harness/stream";
import type { RootServerTransport } from "@harness/transport";
import { effectScope, onScopeDispose, type EffectScope } from "reactivity";
import { classifySshPrompt, createAskPassServer, type AskPassHandle } from "./askpass.ts";
import {
  SshHarnessRpcContract,
  SshHarnessStreamContract,
  type AddSshHarnessInput,
  type SshPrompt,
} from "./contract.ts";
import { addSshConfigHost, listSshConfigHosts } from "./ssh-config.ts";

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
}

export interface UseSshHarnessesOptions {
  readonly resolveBoot?: () => Promise<SshAutoBootConfig>;
  readonly createReverseTransport?: (harnessId: string) => RootServerTransport | undefined;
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

export class SshHarnessService {
  readonly meta: HarnessMetadata;
  private readonly options: SshHarnessOptions;
  private stdio: StdioHarnessService | undefined;
  private askpass: AskPassHandle | undefined;
  private disposed = false;
  private resolvedCommand: string | undefined;
  private prepareInFlight: Promise<void> | undefined;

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
        const remoteDir = `$HOME/.harness/bin/${boot.version}`;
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
      } else {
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
        });
      }
    })().finally(() => {
      this.prepareInFlight = undefined;
    });
    await this.prepareInFlight;
  }

  async resolveRuntime(): Promise<RootServerTransport> {
    await this.ensurePrepared();
    if (this.disposed || !this.stdio) {
      throw new Error(`SSH harness '${this.meta.harnessId}' is disposed`);
    }
    return this.stdio.resolveRuntime();
  }

  toRegistration(): HarnessRegistration {
    return {
      meta: this.meta,
      resolveRuntime: () => this.resolveRuntime(),
      dispose: () => this.dispose(),
    };
  }

  dispose(): void {
    this.disposed = true;
    this.stdio?.dispose();
    const askpass = this.askpass;
    this.askpass = undefined;
    void askpass?.dispose();
  }
}

interface StoredSshHarnessRow {
  readonly harness_id: string;
  readonly config: string;
}

function createSshRegistration(
  harnessId: string,
  input: AddSshHarnessInput,
  options?: UseSshHarnessesOptions,
  onPrompt?: (request: SshPromptRequest) => Promise<string | undefined>,
  reverseServerTransport?: RootServerTransport,
): HarnessRegistration {
  return new SshHarnessService({
    meta: {
      harnessId,
      name: input.name,
      kind: "ssh",
      location: input.host,
    },
    host: input.host,
    port: input.port,
    identityFile: input.identityFile,
    remoteCommand: input.remoteCommand,
    resolveBoot: options?.resolveBoot,
    onPrompt,
    reverseServerTransport,
  }).toRegistration();
}

export function useSshHarnesses(
  registry: HarnessRegistry,
  options?: UseSshHarnessesOptions,
): void {
  const parentScope = inject(CurrentScope);
  const database = inject(SqliteService);
  const rpcServer = inject(RpcServerService);
  const streamServer = inject(StreamServerService);
  const scopes = new Map<string, EffectScope>();
  const pendingPrompts = new Map<string, (value: string | undefined) => void>();
  const promptListeners = new Set<(prompt: SshPrompt) => void>();

  database.createTable(
    "ssh_harnesses",
    `
    harness_id TEXT PRIMARY KEY,
    config TEXT NOT NULL
  `,
  );

  const onPrompt = (request: SshPromptRequest): Promise<string | undefined> => {
    if (promptListeners.size === 0) return Promise.resolve(undefined);
    const id = randomUUID();
    const payload: SshPrompt = { id, ...request };
    return new Promise<string | undefined>((resolve) => {
      pendingPrompts.set(id, resolve);
      for (const listener of promptListeners) {
        listener(payload);
      }
    });
  };

  function mount(harnessId: string, input: AddSshHarnessInput): void {
    const scope = effectScope(true);
    const harnessScope = parentScope.createChild({ id: `ssh:${harnessId}` });
    scope.run(() => {
      onScopeDispose(() => void harnessScope.dispose());
      const reverseServerTransport = harnessScope.run(() =>
        options?.createReverseTransport?.(harnessId),
      );
      registry.use(
        createSshRegistration(
          harnessId,
          input,
          options,
          onPrompt,
          reverseServerTransport,
        ),
      );
    });
    scopes.set(harnessId, scope);
  }

  const rows = database.read<StoredSshHarnessRow>(
    "SELECT harness_id, config FROM ssh_harnesses ORDER BY rowid ASC",
  );
  for (const row of rows) {
    mount(row.harness_id, JSON.parse(row.config) as AddSshHarnessInput);
  }

  onScopeDispose(() => {
    for (const resolve of pendingPrompts.values()) {
      resolve(undefined);
    }
    pendingPrompts.clear();
    promptListeners.clear();
    for (const scope of scopes.values()) {
      scope.stop();
    }
    scopes.clear();
  });

  streamServer.useHandlers(SshHarnessStreamContract, {
    async *prompts(_input, context) {
      const queue: SshPrompt[] = [];
      let wake: (() => void) | undefined;
      const listener = (prompt: SshPrompt) => {
        queue.push(prompt);
        wake?.();
        wake = undefined;
      };
      promptListeners.add(listener);
      const onAbort = () => {
        wake?.();
        wake = undefined;
      };
      context.signal?.addEventListener("abort", onAbort, { once: true });
      try {
        while (!context.signal?.aborted) {
          if (queue.length > 0) {
            yield queue.shift()!;
            continue;
          }
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
      } finally {
        context.signal?.removeEventListener("abort", onAbort);
        promptListeners.delete(listener);
      }
    },
  });

  rpcServer.useHandlers(SshHarnessRpcContract, {
    async add(input) {
      const harnessId = `ssh-${randomUUID()}`;
      database.write(() => [
        ["INSERT INTO ssh_harnesses (harness_id, config) VALUES (?, ?)", harnessId, JSON.stringify(input)],
      ]);
      mount(harnessId, input);
      return { harnessId };
    },
    async remove({ harnessId }) {
      const scope = scopes.get(harnessId);
      if (scope) {
        scopes.delete(harnessId);
        scope.stop();
      }
      database.write(() => [["DELETE FROM ssh_harnesses WHERE harness_id = ?", harnessId]]);
    },
    async listConfigHosts() {
      return [...(await listSshConfigHosts())];
    },
    async addConfigHost(entry) {
      await addSshConfigHost(entry);
    },
    async respondPrompt({ id, value }) {
      const resolve = pendingPrompts.get(id);
      if (!resolve) return;
      pendingPrompts.delete(id);
      resolve(value);
    },
  });
}

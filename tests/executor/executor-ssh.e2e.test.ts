import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, createConnection } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { brand } from "../../packages/brand/src/index.ts";
import { build } from "vite-plus";
import { z } from "zod";
import { Scope, inject } from "../../packages/di/src/index.ts";
import { ExecutorManager, type RemoteExecutorId } from "../../packages/executor-manager/src/index.ts";
import { createSshExecutor } from "../../packages/executor-ssh/src/index.ts";
import {
  defineRpcContract,
  rpc,
  RpcClientService,
  RpcServerService,
} from "../../packages/rpc/src/index.ts";
import {
  defineStateSyncContract,
  stateSync,
  StateSyncClientService,
} from "../../packages/state-sync/src/index.ts";
import {
  defineStreamContract,
  stream,
  StreamClientService,
} from "../../packages/stream/src/index.ts";
import { SessionExecutorService } from "../../packages/session-executor/src/index.ts";
import { RootServerTransport, ServerTransport } from "../../packages/transport/src/index.ts";

const execFileAsync = promisify(execFile);

const WorkerRpcContract = defineRpcContract("worker", {
  compute: rpc.call(z.object({ value: z.number() }), z.object({ doubled: z.number() })),
  askHost: rpc.call(z.object({ question: z.string() }), z.object({ answer: z.string() })),
});

const WorkerStreamContract = defineStreamContract("worker", {
  chunks: stream.channel(z.object({ count: z.number() }), z.string()),
});

const WorkerSyncContract = defineStateSyncContract("worker", {
  status: stateSync.value(z.string()),
});

const HostReverseRpcContract = defineRpcContract("host", {
  answer: rpc.call(z.object({ question: z.string() }), z.object({ answer: z.string() })),
});

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForPort(port: number, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await new Promise<boolean>((resolve) => {
      const socket = createConnection({ host: "127.0.0.1", port });
      socket.once("connect", () => {
        socket.destroy();
        resolve(true);
      });
      socket.once("error", () => {
        socket.destroy();
        resolve(false);
      });
    });
    if (ok) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for sshd on port ${port}`);
}

describe("executor ssh end-to-end", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it(
    "bundles an executor worker, transfers it over loopback OpenSSH, and serves RPC, Stream, StateSync, and reverse calls",
    { timeout: 60_000 },
    async () => {
      const tempRoot = await mkdtemp(join(tmpdir(), "harness-exec-ssh-"));
      cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));

      // 1. Start loopback OpenSSH daemon
      const hostKeyPath = join(tempRoot, "ssh_host_ed25519_key");
      const clientKeyPath = join(tempRoot, "client_ed25519_key");
      await execFileAsync("ssh-keygen", ["-t", "ed25519", "-N", "", "-f", hostKeyPath]);
      await execFileAsync("ssh-keygen", ["-t", "ed25519", "-N", "", "-f", clientKeyPath]);
      const clientPub = await readFile(`${clientKeyPath}.pub`, "utf8");
      const authorizedKeysPath = join(tempRoot, "authorized_keys");
      await writeFile(authorizedKeysPath, clientPub, { mode: 0o600 });

      const port = await getFreePort();
      const sshdConfigPath = join(tempRoot, "sshd_config");
      const pidFilePath = join(tempRoot, "sshd.pid");
      await writeFile(
        sshdConfigPath,
        [
          `Port ${port}`,
          "ListenAddress 127.0.0.1",
          `HostKey ${hostKeyPath}`,
          `AuthorizedKeysFile ${authorizedKeysPath}`,
          `PidFile ${pidFilePath}`,
          "StrictModes no",
          "PasswordAuthentication no",
          "PubkeyAuthentication yes",
          "KbdInteractiveAuthentication no",
          "UsePAM no",
        ].join("\n") + "\n",
      );

      let sshdStderr = "";
      const sshd: ChildProcess = spawn("/usr/sbin/sshd", ["-D", "-e", "-f", sshdConfigPath], {
        stdio: ["ignore", "ignore", "pipe"],
      });
      sshd.stderr?.setEncoding("utf8");
      sshd.stderr?.on("data", (chunk: string) => {
        sshdStderr += chunk;
      });
      cleanups.push(async () => {
        if (sshd.exitCode === null) {
          sshd.kill("SIGTERM");
          await new Promise<void>((resolve) => sshd.once("exit", () => resolve()));
        }
      });

      try {
        await waitForPort(port);
      } catch (err) {
        throw new Error(`${(err as Error).message}\nsshd stderr:\n${sshdStderr}`);
      }

      // 2. Bundle an executor worker entry
      const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
      const diEntry = join(repoRoot, "packages/di/src/index.ts");
      const executorStdioEntry = join(repoRoot, "packages/executor-stdio/src/index.ts");
      const executorRuntimeEntry = join(repoRoot, "packages/executor-runtime/src/index.ts");
      const rpcEntry = join(repoRoot, "packages/rpc/src/index.ts");
      const streamEntry = join(repoRoot, "packages/stream/src/index.ts");
      const stateSyncEntry = join(repoRoot, "packages/state-sync/src/index.ts");
      const zodEntry = fileURLToPath(import.meta.resolve("zod"));

      const workerEntryPath = join(tempRoot, "worker-entry.ts");
      await writeFile(
        workerEntryPath,
        `
        import { z } from ${JSON.stringify(zodEntry)};
        import { inject } from ${JSON.stringify(diEntry)};
        import { useExecutorSession } from ${JSON.stringify(executorRuntimeEntry)};
        import { serveExecutorStdio, StdioExecutorServerService } from ${JSON.stringify(executorStdioEntry)};
        import { defineRpcContract, rpc, RpcServerService } from ${JSON.stringify(rpcEntry)};
        import { defineStreamContract, stream, StreamServerService } from ${JSON.stringify(streamEntry)};
        import {
          defineStateSyncContract,
          stateSync,
          StateSyncServerService,
          SyncedValueHost,
        } from ${JSON.stringify(stateSyncEntry)};

        const WorkerRpcContract = defineRpcContract("worker", {
          compute: rpc.call(z.object({ value: z.number() }), z.object({ doubled: z.number() })),
          askHost: rpc.call(z.object({ question: z.string() }), z.object({ answer: z.string() })),
        });
        const WorkerStreamContract = defineStreamContract("worker", {
          chunks: stream.channel(z.object({ count: z.number() }), z.string()),
        });
        const WorkerSyncContract = defineStateSyncContract("worker", {
          status: stateSync.value(z.string()),
        });

        const runtime = await serveExecutorStdio({
          scopeId: "ssh-worker",
          setup() {
            const stdioServer = inject(StdioExecutorServerService);
            useExecutorSession(() => {
              inject(RpcServerService).useHandlers(WorkerRpcContract, {
                async compute({ value }) {
                  return { doubled: value * 2 };
                },
                async askHost({ question }) {
                  const raw = await stdioServer.reverseClient.call("rpc:host.answer", {
                    body: JSON.stringify({ question }),
                  });
                  return JSON.parse(raw as string);
                },
              });
              inject(StreamServerService).useHandlers(WorkerStreamContract, {
                async *chunks({ count }) {
                  for (let i = 1; i <= count; i++) {
                    yield "ssh-item-" + i;
                  }
                },
              });
              const statusHost = new SyncedValueHost("ssh-ready");
              inject(StateSyncServerService).useHandlers(WorkerSyncContract, {
                status: () => statusHost,
              });
            });
          },
        });

        process.on("SIGTERM", () => {
          runtime.dispose();
          process.exit(0);
        });
        `,
      );

      const bundleDir = join(tempRoot, "bundle");
      await build({
        root: repoRoot,
        logLevel: "silent",
        ssr: { noExternal: true },
        build: {
          ssr: true,
          target: "node26",
          outDir: bundleDir,
          rolldownOptions: {
            input: { executor: workerEntryPath },
            output: {
              entryFileNames: "[name].mjs",
              chunkFileNames: "[name]-[hash].mjs",
            },
          },
        },
      });

      const bundleFiles = (await readdir(bundleDir)).filter((f) => f.endsWith(".mjs"));
      const entryBytes = await readFile(join(bundleDir, "executor.mjs"));
      const version = createHash("sha256").update(entryBytes).digest("hex").slice(0, 12);
      const remoteDir = join(tempRoot, "remote-bin", version);

      // 3. Connect via ExecutorManager + createSshExecutor with resolveBoot
      const hostScope = Scope.createRoot({ id: "host-ssh-e2e" });
      cleanups.push(() => hostScope.dispose());
      hostScope.provideAll([
        [ServerTransport, RootServerTransport],
        RpcServerService,
        ExecutorManager,
      ]);
      hostScope.setup(() => {
        inject(RpcServerService).useHandlers(HostReverseRpcContract, {
          async answer({ question }) {
            return { answer: `host-ack:${question}` };
          },
        });
      });
      await hostScope.ready();

      const reverseServerTransport = hostScope.get(ServerTransport) as RootServerTransport;
      const manager = hostScope.get(ExecutorManager);
      const user = userInfo().username;
      let bootCalls = 0;

      const workerId = brand<RemoteExecutorId>("ssh-worker-1");
      manager.register(
        createSshExecutor({
          executorId: workerId,
          host: `${user}@127.0.0.1`,
          port,
          identityFile: clientKeyPath,
          sshOptions: ["-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null"],
          resolveBoot: async () => {
            bootCalls++;
            return {
              version,
              bundleDir,
              files: bundleFiles,
              entry: "executor.mjs",
              remoteDir,
            };
          },
          reverseServerTransport,
        }),
      );

      const sessionScope = hostScope.createChild();
      sessionScope.provide(SessionExecutorService);
      await sessionScope.ready();
      const session = sessionScope.get(SessionExecutorService);
      const workerScope = await session.attach(workerId);
      expect(bootCalls).toBe(1);
      await expect(access(join(remoteDir, ".ready"))).resolves.toBeUndefined();
      expect(manager.executors.get(workerId)?.status).toBe("connected");

      const rpcClient = workerScope.run(() => inject(RpcClientService).use(WorkerRpcContract));
      const streamClient = workerScope.run(() =>
        inject(StreamClientService).use(WorkerStreamContract),
      );
      const syncClient = workerScope.run(() =>
        inject(StateSyncClientService).use(WorkerSyncContract),
      );

      const { signal } = new AbortController();
      await expect(rpcClient.compute({ value: 21 }, signal)).resolves.toEqual({ doubled: 42 });

      const chunks: string[] = [];
      for await (const chunk of streamClient.chunks({ count: 3 }, signal)) {
        chunks.push(chunk);
      }
      expect(chunks).toEqual(["ssh-item-1", "ssh-item-2", "ssh-item-3"]);

      await vi.waitFor(() => {
        expect(syncClient.status.synced).toBe(true);
        expect(syncClient.status.value).toBe("ssh-ready");
      });

      await expect(rpcClient.askHost({ question: "ping" }, signal)).resolves.toEqual({
        answer: "host-ack:ping",
      });

      await manager.unregister(workerId);
      expect(manager.executors.get(workerId)).toBeUndefined();
      await vi.waitFor(() => expect(session.get(workerId)).toBeUndefined());
      await expect(session.attach(workerId)).rejects.toThrow(
        "Executor 'ssh-worker-1' is not registered",
      );
    },
  );
});

import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { brand } from "../../packages/brand/src/index.ts";
import { build } from "vite-plus";
import { Context } from "../../packages/context/src/index.ts";
import { createDescriptor, Scope } from "../../packages/di/src/index.ts";
import { ExecutorManager, type RemoteExecutorId } from "../../packages/executor-manager/src/index.ts";
import { createSshExecutor } from "../../packages/executor-ssh/src/index.ts";
import { LinkedTree } from "../../packages/linked-tree/src/index.ts";
import { ToolCallBlock, type ToolCallId } from "../../packages/llm/src/index.ts";
import {
  useBashTool,
  useEditTool,
  useReadTool,
  useWriteTool,
} from "../../packages/pi-tools/src/setups.ts";
import { RemotePackageService } from "../../packages/remote-package/src/index.ts";
import { useRemotePackageHandlers } from "../../packages/remote-package/src/setups.ts";
import { RpcServerService } from "../../packages/rpc/src/index.ts";
import { SessionExecutorService } from "../../packages/session-executor/src/index.ts";
import { SqliteService } from "../../packages/sqlite/src/index.ts";
import { ToolCallService } from "../../packages/tool-call/src/index.ts";
import { RootServerTransport, ServerTransport } from "../../packages/transport/src/index.ts";

const execFileAsync = promisify(execFile);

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

describe("pi-tools split Z/W dynamic modules over SSH", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it(
    "boots minimal W base over SSH, auto-mounts @harness/pi-tools/executor from Z, and executes write/read/edit/bash tools",
    { timeout: 60_000 },
    async () => {
      const tempRoot = await mkdtemp(join(tmpdir(), "harness-pi-ssh-"));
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

      const sshd: ChildProcess = spawn("/usr/sbin/sshd", ["-D", "-e", "-f", sshdConfigPath], {
        stdio: ["ignore", "ignore", "pipe"],
      });
      cleanups.push(async () => {
        if (sshd.exitCode === null) {
          sshd.kill("SIGTERM");
          await new Promise<void>((resolve) => sshd.once("exit", () => resolve()));
        }
      });
      await waitForPort(port);

      // 2. Bundle minimal static W base (no pi-tools inside!)
      const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
      const execStdioEntry = join(repoRoot, "packages/executor-stdio/src/index.ts");
      const wBasePath = join(tempRoot, "w-base.ts");
      const pkgCacheDir = join(tempRoot, "remote-pkg-cache");
      await writeFile(
        wBasePath,
        `
        import { serveExecutorStdio } from ${JSON.stringify(execStdioEntry)};
        const runtime = await serveExecutorStdio({ scopeId: "w-base" });
        process.on("SIGTERM", () => {
          runtime.dispose();
          process.exit(0);
        });
        `,
      );

      const bundleDir = join(tempRoot, "w-bundle");
      await build({
        root: repoRoot,
        logLevel: "silent",
        ssr: { noExternal: true },
        build: {
          ssr: true,
          target: "node26",
          outDir: bundleDir,
          rolldownOptions: {
            input: { executor: wBasePath },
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

      // 3. Boot Z host scope with RemotePackageService + ExecutorManager
      const hostScope = Scope.createRoot({ id: "z-host" });
      cleanups.push(() => hostScope.dispose());
      hostScope.provideAll([
        [ServerTransport, RootServerTransport],
        RpcServerService,
        RemotePackageService,
        ExecutorManager,
      ]);
      hostScope.setup(() => {
        useRemotePackageHandlers();
      });
      await hostScope.ready();

      const pkgService = hostScope.get(RemotePackageService);
      cleanups.push(
        pkgService.register({
          id: "@harness/pi-tools/executor",
          entry: join(repoRoot, "packages/pi-tools/src/executor/index.ts"),
          revision: "v1",
          root: repoRoot,
        }),
      );

      const reverseServerTransport = hostScope.get(ServerTransport) as RootServerTransport;
      const executors = hostScope.get(ExecutorManager);
      const executorId = brand<RemoteExecutorId>("ssh-pi");
      executors.register(
        createSshExecutor({
          executorId,
          host: `${userInfo().username}@127.0.0.1`,
          port,
          identityFile: clientKeyPath,
          sshOptions: ["-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null"],
          resolveBoot: async () => ({
            version,
            bundleDir,
            files: bundleFiles,
            entry: "executor.mjs",
            remoteDir,
          }),
          reverseServerTransport,
        }),
      );

      // 4. Create Z Session Scope with ToolCallService and mount Z-side pi-tools into executor child scope
      const sessionScope = hostScope.createChild({ id: "z-session" });
      cleanups.push(() => sessionScope.dispose());
      sessionScope.provideAll([
        createDescriptor(SqliteService, { path: ":memory:" }),
        LinkedTree,
        Context,
        ToolCallService,
        SessionExecutorService,
      ]);
      await sessionScope.ready();

      await executors.load(executorId, { id: "@harness/pi-tools/executor", revision: "v1" });
      const workerScope = await sessionScope.get(SessionExecutorService).attach(executorId);
      workerScope.setup(() => {
        useWriteTool();
        useReadTool();
        useEditTool();
        useBashTool("sess-1");
      });
      await workerScope.ready();

      const toolCall = sessionScope.get(ToolCallService);
      const targetFile = join(tempRoot, "workspace", "hello.txt");
      const { signal } = new AbortController();

      // 5. Execute real pi-tools via Z's ToolCallService -> W over SSH
      const [writeRes] = await toolCall.execute(
        [
          ToolCallBlock.create({
            id: brand<ToolCallId>("tc-write"),
            name: "write",
            arguments: JSON.stringify({ path: targetFile, content: "hello\nworld\n" }),
          }),
        ],
        { abortSignal: signal },
      );
      if (writeRes.isError) {
        throw new Error(`write failed: ${JSON.stringify(writeRes.content)}`);
      }
      expect(writeRes.isError).toBe(false);

      const [editRes] = await toolCall.execute(
        [
          ToolCallBlock.create({
            id: brand<ToolCallId>("tc-edit"),
            name: "edit",
            arguments: JSON.stringify({
              path: targetFile,
              edits: [{ oldText: "world", newText: "ssh-executor" }],
            }),
          }),
        ],
        { abortSignal: signal },
      );
      expect(editRes.isError).toBe(false);
      expect(editRes.content[0]).toMatchObject({
        text: `Successfully replaced 1 block(s) in ${targetFile}.`,
      });

      const [readRes] = await toolCall.execute(
        [
          ToolCallBlock.create({
            id: brand<ToolCallId>("tc-read"),
            name: "read",
            arguments: JSON.stringify({ path: targetFile }),
          }),
        ],
        { abortSignal: signal },
      );
      expect(readRes.isError).toBe(false);
      expect(readRes.content[0]).toMatchObject({
        text: "hello\nssh-executor\n",
      });

      const [bashRes] = await toolCall.execute(
        [
          ToolCallBlock.create({
            id: brand<ToolCallId>("tc-bash"),
            name: "bash",
            arguments: JSON.stringify({ command: `cat ${JSON.stringify(targetFile)}` }),
          }),
        ],
        { abortSignal: signal },
      );
      expect(bashRes.isError).toBe(false);
      expect(bashRes.content[0]).toMatchObject({
        text: "hello\nssh-executor\n",
      });
    },
  );
});

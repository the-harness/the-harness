import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { brand } from "../../packages/brand/src/index.ts";
import type { ToolCallId } from "../../packages/llm/src/index.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

// Polls a real OS child process writing its PID file; fake timers cannot drive external process startup.
async function waitForFile(path: string, timeoutMs = 5_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(path)) {
      const content = (await readFile(path, "utf8")).trim();
      if (content.length > 0) return content;
    }
    const tick = Promise.withResolvers<void>();
    setTimeout(tick.resolve, 20);
    await tick.promise;
  }
  throw new Error(`Timed out waiting for ${path}`);
}

async function setupBashTool(cwd: string) {
  const harness = await createHarnessModules();
  const [context, cwdModule, di, linkedTree, llm, sqlite, bash, toolCall] =
    await Promise.all([
      harness.load<typeof import("../../packages/context/src/index.ts")>(
        "/packages/context/src/index.ts",
      ),
      harness.load<typeof import("../../packages/cwd/src/index.ts")>(
        "/packages/cwd/src/index.ts",
      ),
      harness.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      harness.load<typeof import("../../packages/linked-tree/src/index.ts")>(
        "/packages/linked-tree/src/index.ts",
      ),
      harness.load<typeof import("../../packages/llm/src/index.ts")>(
        "/packages/llm/src/index.ts",
      ),
      harness.load<typeof import("../../packages/sqlite/src/index.ts")>(
        "/packages/sqlite/src/index.ts",
      ),
      harness.load<typeof import("../../packages/dsh-tools/src/setups.ts")>(
        "/packages/dsh-tools/src/setups.ts",
      ),
      harness.load<typeof import("../../packages/tool-call/src/index.ts")>(
        "/packages/tool-call/src/index.ts",
      ),
    ]);
  const scope = di.Scope.createRoot();
  scope.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
    linkedTree.LinkedTree,
    context.Context,
    di.createDescriptor(cwdModule.CwdService, cwd),
    toolCall.ToolCallService,
  ]);
  scope.setup(() => bash.useBashTool());
  await scope.ready();
  return {
    harness,
    scope,
    llm,
    service: scope.get(toolCall.ToolCallService),
    dispose: async () => {
      scope.dispose();
      await harness.close();
    },
  };
}

function childWriterCommand(
  pidFile: string,
  options: { ignoreSigterm?: boolean; termFile?: string; detachStdio?: boolean } = {},
): string {
  const normalizedPidFile = pidFile.replaceAll("\\", "/");
  const termWrite = options.termFile
    ? `require("fs").writeFileSync(${JSON.stringify(options.termFile.replaceAll("\\", "/"))}, "term");`
    : "";
  const guard = options.ignoreSigterm ? `process.on("SIGTERM", () => { ${termWrite} }); ` : "";
  const script = `${guard}require("fs").writeFileSync(${JSON.stringify(normalizedPidFile)}, String(process.pid)); setTimeout(() => {}, 30000);`;
  const escaped = script.replaceAll("'", "'\\''");
  if (options.detachStdio) {
    return `node -e '${escaped}' </dev/null >/dev/null 2>&1 & sleep 30`;
  }
  return `node -e '${escaped}' & child=$!; wait $child`;
}

async function waitForExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true;
    const tick = Promise.withResolvers<void>();
    setTimeout(tick.resolve, 50);
    await tick.promise;
  }
  return !isPidAlive(pid);
}

describe("dsh bash tool process group cleanup", () => {
  it("kills child pipeline processes when a foreground command times out", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "harness-dsh-bash-timeout-"));
    const pidFile = join(cwd, "child.pid");
    const env = await setupBashTool(cwd);
    try {
      const results = await env.service.execute([
        env.llm.ToolCallBlock.create({
          id: brand<ToolCallId>("dsh-bash-timeout"),
          name: "bash",
          arguments: JSON.stringify({
            description: "Spawn child process that outlives parent",
            command: childWriterCommand(pidFile),
            timeoutMs: 1_500,
          }),
        }),
      ]);
      const text = env.llm.extractText(results[0]!.content);
      expect(text).toContain("[timed out after 1500ms]");
      const pid = Number((await readFile(pidFile, "utf8")).trim());
      expect(pid).toBeGreaterThan(0);
      expect(isPidAlive(pid)).toBe(false);
    } finally {
      if (existsSync(pidFile)) {
        const pid = Number((await readFile(pidFile, "utf8")).trim());
        if (pid > 0 && isPidAlive(pid)) process.kill(pid, "SIGKILL");
      }
      await env.dispose();
      await rm(cwd, { recursive: true, force: true });
    }
  }, 15_000);

  it("kills child processes when a foreground command is aborted", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "harness-dsh-bash-abort-"));
    const pidFile = join(cwd, "child.pid");
    const env = await setupBashTool(cwd);
    const controller = new AbortController();
    try {
      const run = env.service.execute(
        [
          env.llm.ToolCallBlock.create({
            id: brand<ToolCallId>("dsh-bash-abort"),
            name: "bash",
            arguments: JSON.stringify({
              description: "Spawn child process for abort test",
              command: childWriterCommand(pidFile),
              timeoutMs: 30_000,
            }),
          }),
        ],
        { abortSignal: controller.signal },
      );
      const pid = Number(await waitForFile(pidFile, 10_000));
      controller.abort();
      await run;
      expect(isPidAlive(pid)).toBe(false);
    } finally {
      if (existsSync(pidFile)) {
        const pid = Number((await readFile(pidFile, "utf8")).trim());
        if (pid > 0 && isPidAlive(pid)) process.kill(pid, "SIGKILL");
      }
      await env.dispose();
      await rm(cwd, { recursive: true, force: true });
    }
  }, 15_000);

  it("escalates to SIGKILL when a descendant ignores SIGTERM", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "harness-dsh-bash-sigkill-"));
    const pidFile = join(cwd, "child.pid");
    const termFile = join(cwd, "child.term");
    const env = await setupBashTool(cwd);
    try {
      const start = Date.now();
      const results = await env.service.execute([
        env.llm.ToolCallBlock.create({
          id: brand<ToolCallId>("dsh-bash-sigkill"),
          name: "bash",
          arguments: JSON.stringify({
            description: "Spawn child that ignores SIGTERM",
            command: childWriterCommand(pidFile, { ignoreSigterm: true, termFile }),
            timeoutMs: 1_500,
          }),
        }),
      ]);
      const elapsed = Date.now() - start;
      const text = env.llm.extractText(results[0]!.content);
      expect(text).toContain("[timed out after 1500ms]");
      expect(elapsed).toBeLessThan(10_000);
      if (process.platform !== "win32") {
        expect(existsSync(termFile)).toBe(true);
        expect(elapsed).toBeGreaterThanOrEqual(4_000);
      }
      const pid = Number((await readFile(pidFile, "utf8")).trim());
      expect(pid).toBeGreaterThan(0);
      expect(isPidAlive(pid)).toBe(false);
    } finally {
      if (existsSync(pidFile)) {
        const pid = Number((await readFile(pidFile, "utf8")).trim());
        if (pid > 0 && isPidAlive(pid)) {
          try {
            process.kill(pid, "SIGKILL");
          } catch {
            // already exited
          }
        }
      }
      await env.dispose();
      await rm(cwd, { recursive: true, force: true });
    }
  }, 15_000);

  it.skipIf(process.platform === "win32")(
    "escalates to SIGKILL even after bash closes stdio when a descendant redirects output",
    async () => {
      const cwd = await mkdtemp(join(tmpdir(), "harness-dsh-bash-detached-stdio-"));
      const pidFile = join(cwd, "child.pid");
      const termFile = join(cwd, "child.term");
      const env = await setupBashTool(cwd);
      const controller = new AbortController();
      try {
        const run = env.service.execute(
          [
            env.llm.ToolCallBlock.create({
              id: brand<ToolCallId>("dsh-bash-detached-stdio"),
              name: "bash",
              arguments: JSON.stringify({
                description: "Spawn SIGTERM-ignoring child with redirected stdio",
                command: childWriterCommand(pidFile, {
                  ignoreSigterm: true,
                  termFile,
                  detachStdio: true,
                }),
                timeoutMs: 30_000,
              }),
            }),
          ],
          { abortSignal: controller.signal },
        );
        const pid = Number(await waitForFile(pidFile, 10_000));
        const abortedAt = Date.now();
        controller.abort();
        await run;
        expect(await waitForFile(termFile, 2_000)).toBe("term");
        expect(await waitForExit(pid, 6_000)).toBe(true);
        const elapsed = Date.now() - abortedAt;
        expect(elapsed).toBeGreaterThanOrEqual(2_500);
      } finally {
        if (existsSync(pidFile)) {
          const pid = Number((await readFile(pidFile, "utf8")).trim());
          if (pid > 0 && isPidAlive(pid)) {
            try {
              process.kill(pid, "SIGKILL");
            } catch {
              // already exited
            }
          }
        }
        await env.dispose();
        await rm(cwd, { recursive: true, force: true });
      }
    },
    15_000,
  );
});

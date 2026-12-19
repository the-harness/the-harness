import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type CodexModule = typeof import("../../packages/codex-tools/src/executor/exec.ts");
type JobsModule = typeof import("../../packages/jobs/src/index.ts");
let harness: HarnessModules;
let codex: CodexModule;
let jobs: JobsModule;
let di: typeof import("../../packages/di/src/index.ts");
let cwd: typeof import("../../packages/cwd/src/index.ts");
let applyPatch: typeof import("../../packages/codex-apply-patch/src/index.ts");

beforeAll(async () => {
  harness = await createHarnessModules();
  [codex, jobs, di, cwd, applyPatch] = await Promise.all([
    harness.load<CodexModule>("/packages/codex-tools/src/executor/exec.ts"),
    harness.load<JobsModule>("/packages/jobs/src/index.ts"),
    harness.load<typeof di>("/packages/di/src/index.ts"),
    harness.load<typeof cwd>("/packages/cwd/src/index.ts"),
    harness.load<typeof applyPatch>("/packages/codex-apply-patch/src/index.ts"),
  ]);
});
afterAll(async () => { await harness.close(); });

async function createJobScope() {
  const scope = di.createRootScope({ id: "exec-io" });
  scope.provideAll([jobs.JobService, cwd.CwdService, applyPatch.CodexApplyPatchService]);
  await scope.ready();
  const jobService = scope.get(jobs.JobService);
  const store = scope.run(() => new codex.ExecSessionStore(
    jobService, scope.get(cwd.CwdService), scope.get(applyPatch.CodexApplyPatchService),
  ));
  return { scope, jobService, store };
}

async function stopJobs(jobService: InstanceType<JobsModule["JobService"]>): Promise<void> {
  void jobService.root.abort("test cleanup");
  await jobService.root.done.catch(() => {});
}

interface ExecResponse {
  readonly chunkId: string;
  readonly status: string;
  readonly originalTokenCount: number;
  readonly output: string;
  readonly sessionId?: number;
}

function parseExec(text: string): ExecResponse {
  const match =
    /^Chunk ID: ([0-9a-f]{6})\nWall time: [\d.]+ seconds\n(Process (?:exited with code -?\d+|running with session ID \d+))\nOriginal token count: (\d+)\nOutput:(?:\n([\s\S]*))?$/.exec(
      text,
    );
  if (!match) throw new Error(`Unexpected exec output: ${text}`);
  const session = /^Process running with session ID (\d+)$/.exec(match[2]!);
  return {
    chunkId: match[1]!,
    status: session ? "running" : match[2]!,
    originalTokenCount: Number(match[3]),
    output: match[4] ?? "",
    sessionId: session ? Number(session[1]) : undefined,
  };
}

describe("codex exec IO e2e", () => {
  it("releases timed out and aborted polls and preserves final output for a fresh poll", async () => {
    const opened = await createJobScope();
    const spawn = vi.spyOn(opened.jobService, "spawn");
    try {
      const started = parseExec(await opened.store.execCommand({
        cmd: "read line; echo final:$line", yield_time_ms: 250,
      }));
      const job = spawn.mock.results[0]!.value as InstanceType<CodexModule["ExecJob"]>;
      const then = vi.spyOn(job.done, "then");
      for (let index = 0; index < 20; index++) await job.collect(1);
      const abort = new AbortController();
      const pending = job.collect(30_000, { signal: abort.signal });
      abort.abort(new Error("cancel poll"));
      await expect(pending).rejects.toThrow("cancel poll");
      expect(then).not.toHaveBeenCalled();
      const duringOutput = new AbortController();
      const collecting = job.collect(30_000, {
        signal: duringOutput.signal,
        reportOutput: () => duringOutput.abort(new Error("cancel before buffer collection")),
      });
      const rejected = expect(collecting).rejects.toThrow("cancel before buffer collection");
      expect(await job.write("available\n")).toBe(true);
      await rejected;
      await job.done;
      const cancelled = new AbortController();
      cancelled.abort(new Error("before collection"));
      await expect(job.collect(0, { signal: cancelled.signal })).rejects.toThrow("before collection");
      const finished = parseExec(await opened.store.writeStdin({ session_id: started.sessionId! }));
      expect(finished.status).toBe("Process exited with code 0");
      expect(finished.output).toContain("final:available");
    } finally {
      await stopJobs(opened.jobService);
      opened.scope.dispose();
    }
  });

  it("reports asynchronous stdin pipe errors while both sessions remain pollable", async () => {
    const opened = await createJobScope();
    try {
      const closed = parseExec(await opened.store.execCommand({
        cmd: `exec node -e 'require("node:fs").closeSync(0); console.log("ready"); setTimeout(() => console.log("finished"), 1200)'`,
        yield_time_ms: 250,
      }));
      expect(closed.output).toContain("ready");
      const sibling = parseExec(await opened.store.execCommand({
        cmd: "read line; echo sibling:$line", yield_time_ms: 250,
      }));
      await expect(opened.store.writeStdin({
        session_id: closed.sessionId!, chars: "x".repeat(200_000),
      })).rejects.toThrow("write_stdin failed:");
      const other = parseExec(await opened.store.writeStdin({
        session_id: sibling.sessionId!, chars: "ok\n", yield_time_ms: 1000,
      }));
      expect(other.output).toContain("sibling:ok");
      const finished = parseExec(await opened.store.writeStdin({ session_id: closed.sessionId! }));
      expect(finished.status).toBe("Process exited with code 0");
      expect(finished.output).toContain("finished");
    } finally {
      await stopJobs(opened.jobService);
      opened.scope.dispose();
    }
  });

  it("writes large input through a slow reader and rejects concurrent queued writes", async () => {
    const opened = await createJobScope();
    const spawn = vi.spyOn(opened.jobService, "spawn");
    try {
      const started = parseExec(await opened.store.execCommand({
        cmd: `exec node -e 'process.stdin.pause(); let n=0; setTimeout(() => { process.stdin.on("data", x => { n+=x.length; if(n===200001) { console.log(n); process.exit(0); } }); process.stdin.resume(); }, 500)'`,
        yield_time_ms: 250,
      }));
      const writing = opened.store.writeStdin({
        session_id: started.sessionId!, chars: "😀".repeat(50_000) + "\n", yield_time_ms: 1000,
      });
      await expect(opened.store.writeStdin({
        session_id: started.sessionId!, chars: "extra",
      })).rejects.toThrow("stdin already has a pending write");
      const finished = parseExec(await writing);
      expect(finished.status).toBe("Process exited with code 0");
      expect(finished.output).toContain("200001");
      expect(spawn).toHaveBeenCalledOnce();
    } finally {
      await stopJobs(opened.jobService);
      opened.scope.dispose();
    }
  });

  it.each(["deadline", "abort", "steer"] as const)(
    "releases a blocked stdin write on %s and keeps the live session pollable",
    async (mode) => {
      const opened = await createJobScope();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const started = parseExec(await opened.store.execCommand({
          cmd: `exec node -e 'console.log("ready"); setTimeout(() => { require("node:fs").closeSync(0); console.log("closed"); }, 1200); setTimeout(() => console.log("finished"), 1500)'`,
          tty: true, yield_time_ms: 250,
        }));
        expect(started.output).toContain("ready");
        const controller = new AbortController();
        const start = performance.now();
        const writing = opened.store.writeStdin({
          session_id: started.sessionId!, chars: "x".repeat(4 * 1024 * 1024),
          yield_time_ms: mode === "deadline" ? 250 : 10_000,
        }, mode === "abort" ? { signal: controller.signal } : { steerSignal: controller.signal });
        if (mode !== "deadline") timer = setTimeout(() => controller.abort(new Error("stop write")), 30);
        await expect(writing).rejects.toThrow(
          `a prefix may have reached the process, so retrying may duplicate input. Session ${started.sessionId} remains pollable.`,
        );
        expect(performance.now() - start).toBeLessThan(1000);
        await expect(opened.store.writeStdin({
          session_id: started.sessionId!, chars: "extra",
        })).rejects.toThrow("stdin already has a pending write");
        const sibling = parseExec(await opened.store.execCommand({ cmd: "echo independent", yield_time_ms: 250 }));
        expect(sibling.output).toContain("independent");
        const finished = parseExec(await opened.store.writeStdin({ session_id: started.sessionId! }));
        expect(finished.status).toBe("Process exited with code 0");
        expect(finished.output).toContain("closed");
        expect(finished.output).toContain("finished");
      } finally {
        clearTimeout(timer);
        await stopJobs(opened.jobService);
        opened.scope.dispose();
      }
    },
  );

});

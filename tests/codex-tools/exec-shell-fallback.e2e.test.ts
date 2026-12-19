import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

let harness: HarnessModules;
let workspace: string;

beforeAll(async () => {
  harness = await createHarnessModules();
  workspace = mkdtempSync(join(tmpdir(), "codex-exec-shell-fallback-"));
});

afterAll(async () => {
  await harness?.close();
  if (workspace) rmSync(workspace, { recursive: true, force: true });
});

describe("codex-tools ExecSessionStore shell fallback and spawn errors", () => {
  it("falls back to default shell for empty/whitespace shell and workdir, and fails fast on spawn errors", async () => {
    const [di, cwdMod, jobsMod, applyPatchMod, execMod] = await Promise.all([
      harness.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      harness.load<typeof import("../../packages/cwd/src/index.ts")>("/packages/cwd/src/index.ts"),
      harness.load<typeof import("../../packages/jobs/src/index.ts")>("/packages/jobs/src/index.ts"),
      harness.load<typeof import("../../packages/codex-apply-patch/src/index.ts")>(
        "/packages/codex-apply-patch/src/index.ts",
      ),
      harness.load<typeof import("../../packages/codex-tools/src/executor/exec.ts")>(
        "/packages/codex-tools/src/executor/exec.ts",
      ),
    ]);

    const scope = di.Scope.createRoot({ id: "codex-exec-test" });
    try {
      scope.provideAll([
        di.createDescriptor(cwdMod.CwdService, workspace),
        jobsMod.JobService,
        applyPatchMod.CodexApplyPatchService,
      ]);
      await scope.ready();

      const store = scope.run(
        () =>
          new execMod.ExecSessionStore(
            scope.get(jobsMod.JobService),
            scope.get(cwdMod.CwdService),
            scope.get(applyPatchMod.CodexApplyPatchService),
          ),
      );

      // 1. Empty string shell (as emitted by DeepSeek-V4.1-Flash) falls back to default shell.
      const outEmpty = await store.execCommand({
        cmd: "echo hello-empty-shell",
        shell: "",
        tty: false,
        login: false,
      });
      expect(outEmpty).toContain("Process exited with code 0");
      expect(outEmpty).toContain("hello-empty-shell");

      // 2. Whitespace-only shell and workdir fall back to defaults.
      const outWhitespace = await store.execCommand({
        cmd: "echo hello-ws",
        shell: "   ",
        workdir: "   ",
        login: false,
      });
      expect(outWhitespace).toContain("Process exited with code 0");
      expect(outWhitespace).toContain("hello-ws");

      // 3. Async ENOENT spawn error fails immediately (no 10s yield hang).
      const tAsync = performance.now();
      await expect(
        store.execCommand({
          cmd: "echo nope",
          shell: "/nonexistent/codex-shell-binary-xyz",
          login: false,
          yield_time_ms: 10_000,
        }),
      ).rejects.toThrow(/exec_command failed:.*ENOENT/);
      expect(performance.now() - tAsync).toBeLessThan(3_000);

      // 4. Synchronous spawn() throw (e.g. NUL byte in shell path) fails immediately without hanging.
      const tSync = performance.now();
      await expect(
        store.execCommand({
          cmd: "echo nope",
          shell: "/bin/sh\0bad",
          login: false,
          yield_time_ms: 10_000,
        }),
      ).rejects.toThrow(/exec_command failed:/);
      expect(performance.now() - tSync).toBeLessThan(3_000);
    } finally {
      scope.dispose();
    }
  });
});

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vite-plus/test";
import { createExtensionHostFixture } from "../helpers/extension-host.ts";

const roots: string[] = [];

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "harness-ext-host-sigkill-"));
  roots.push(dir);
  return dir;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

async function waitForExit(pid: number, timeoutMs = 4000): Promise<boolean> {
  try {
    await vi.waitFor(() => expect(isProcessAlive(pid)).toBe(false), {
      timeout: timeoutMs,
      interval: 50,
    });
    return true;
  } catch {
    return !isProcessAlive(pid);
  }
}

afterAll(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe("extension host shutdown SIGKILL escalation", () => {
  it("force-kills a worker that does not exit on SIGTERM", async () => {
    const extRoot = tempRoot();
    const workspaceRoot = tempRoot();
    const extDir = join(extRoot, "hang-on-shutdown");
    mkdirSync(extDir, { recursive: true });
    writeFileSync(
      join(extDir, "package.json"),
      JSON.stringify({
        name: "hang-on-shutdown",
        publisher: "harness-test",
        version: "0.0.1",
        main: "./extension.js",
        activationEvents: ["onCommand:hang.pid"],
      }),
    );
    writeFileSync(
      join(extDir, "extension.js"),
      `
const vscode = require("vscode");
exports.activate = (context) => {
  process.on("SIGTERM", () => {});
  context.subscriptions.push(
    vscode.commands.registerCommand("hang.pid", () => process.pid),
  );
};
exports.deactivate = () => new Promise(() => {});
`,
    );

    const fixture = await createExtensionHostFixture();
    const off = fixture.service.onMainThreadCall((_sessionId, _method, _args, requestId) => {
      fixture.service.resolveMainCall(requestId, undefined);
    });
    const sessionId = "sigkill-session";
    let workerPid: number | undefined;
    try {
      await fixture.service.scanExtensions(extRoot);
      await fixture.service.startSession(sessionId, [workspaceRoot]);
      workerPid = await fixture.service.executeCommand<number>(sessionId, "hang.pid");
      expect(typeof workerPid).toBe("number");
      expect(isProcessAlive(workerPid)).toBe(true);

      await fixture.service.stopSession(sessionId);
      expect(await waitForExit(workerPid, 3000)).toBe(true);
    } finally {
      off();
      if (workerPid !== undefined && isProcessAlive(workerPid)) {
        try {
          process.kill(workerPid, "SIGKILL");
        } catch {}
      }
      await fixture.dispose(sessionId);
    }
  }, 15_000);
});

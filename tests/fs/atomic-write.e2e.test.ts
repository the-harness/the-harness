import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

let workDir: string;

beforeEach(() => {
  workDir = mkdtempSync(path.join(tmpdir(), "harness-atomic-write-"));
});

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true });
});

it("preserves existing file bytes and permissions on write failure and cleans up temp files", async () => {
  const modules = await createHarnessModules();
  try {
    const [di, fsNode] = await Promise.all([
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/fs-node/src/index.ts")>("/packages/fs-node/src/index.ts"),
    ]);

    const scope = di.Scope.createRoot();
    try {
      scope.provideAll([di.createDescriptor(fsNode.NodeFsService, { stateDir: path.join(workDir, "state") })]);
      await scope.ready();
      const nodeFs = scope.get(fsNode.NodeFsService);

      const filePath = path.join(workDir, "data.txt");
      writeFileSync(filePath, "original-28-bytes-preserved!");
      if (process.platform !== "win32") {
        chmodSync(filePath, 0o750);
      }

      const initialStat = await nodeFs.stat(filePath);
      const controller = new AbortController();
      controller.abort(new Error("simulated mid-write abort"));

      await expect(
        nodeFs.write(
          filePath,
          new TextEncoder().encode("corrupted-partial-replacement"),
          { expectedVersion: initialStat.version },
          controller.signal,
        ),
      ).rejects.toThrow();

      // Original bytes remain intact and no temp files are left behind
      expect(readFileSync(filePath, "utf8")).toBe("original-28-bytes-preserved!");
      expect(readdirSync(workDir).filter((name) => name !== "state" && name !== "data.txt")).toEqual([]);

      // Successful atomic write preserves permissions and updates version
      const updated = await nodeFs.write(
        filePath,
        new TextEncoder().encode("updated-content"),
        { expectedVersion: initialStat.version },
      );
      expect(readFileSync(filePath, "utf8")).toBe("updated-content");
      if (process.platform !== "win32") {
        expect(statSync(filePath).mode & 0o777).toBe(0o750);
      }
      expect(updated.version).not.toBe(initialStat.version);
      expect(readdirSync(workDir).filter((name) => name !== "state" && name !== "data.txt")).toEqual([]);
    } finally {
      scope.dispose();
    }
  } finally {
    await modules.close();
  }
});

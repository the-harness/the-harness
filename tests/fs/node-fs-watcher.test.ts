import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type FsNodeIndexModule = typeof import("../../packages/fs-node/src/index.ts");
type FsNodeWatcherModule = typeof import("../../packages/fs-node/src/watcher.ts");
type NodeWatchEvent = import("../../packages/fs-node/src/index.ts").NodeWatchEvent;

let harness: HarnessModules;
let fsNodeIndex: FsNodeIndexModule;
let fsNodeWatcher: FsNodeWatcherModule;
let workDir: string;

beforeAll(async () => {
  harness = await createHarnessModules();
  [fsNodeIndex, fsNodeWatcher] = await Promise.all([
    harness.load<FsNodeIndexModule>("/packages/fs-node/src/index.ts"),
    harness.load<FsNodeWatcherModule>("/packages/fs-node/src/watcher.ts"),
  ]);
});

afterAll(async () => {
  await harness.close();
});

beforeEach(() => {
  workDir = mkdtempSync(path.join(tmpdir(), "harness-node-watcher-"));
});

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true });
});

async function waitFor<T>(
  check: () => T | undefined,
  label: string,
  timeoutMs = 5_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = check();
    if (result !== undefined) return result;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

describe("NodeFsWatcher", () => {
  it("keeps NodeFsWatcher hidden from @harness/fs-node public exports", () => {
    expect("NodeFsWatcher" in fsNodeIndex).toBe(false);
  });

  it("isolates excluded files from recursive dir watchers and detects atomic temp+rename saves", async () => {
    const repoDir = path.join(workDir, "repo");
    const distDir = path.join(repoDir, "dist");
    mkdirSync(distDir, { recursive: true });
    const envFile = path.join(repoDir, ".env");
    const bundleFile = path.join(distDir, "bundle.js");
    const srcFile = path.join(repoDir, "main.ts");
    writeFileSync(envFile, "SECRET=1\n");
    writeFileSync(bundleFile, "console.log(1);\n");
    writeFileSync(srcFile, "export const x = 1;\n");

    const watcher = new fsNodeWatcher.NodeFsWatcher({
      getInstanceId: () => "fsi_watch",
      closeGraceMs: 120,
      debounceMs: 20,
    });

    try {
      const dirEvents: NodeWatchEvent[] = [];
      const envEvents: NodeWatchEvent[] = [];
      const bundleEvents: NodeWatchEvent[] = [];

      const unsubDir = watcher.subscribe(
        [{ path: repoDir, recursive: true, exclude: [".env", "dist", ".git"] }],
        (ev) => dirEvents.push(ev),
      );
      const unsubEnv = watcher.subscribe([{ path: envFile, recursive: false }], (ev) =>
        envEvents.push(ev),
      );
      const unsubBundle = watcher.subscribe([{ path: bundleFile, recursive: false }], (ev) =>
        bundleEvents.push(ev),
      );

      expect(watcher.activeRecursiveWatcherCount).toBe(1);
      expect(watcher.activeParentWatcherCount).toBe(2);

      await new Promise((resolve) => setTimeout(resolve, 60));

      const tmpEnv = path.join(repoDir, ".env.tmp");
      writeFileSync(tmpEnv, "SECRET=2\n");
      renameSync(tmpEnv, envFile);

      writeFileSync(bundleFile, "console.log(2);\n");
      writeFileSync(srcFile, "export const x = 2;\n");

      const envChange = await waitFor(
        () => envEvents.find((e) => e.path === envFile && (e.type === "change" || e.type === "add")),
        "atomic save event on .env",
      );
      expect(envChange.type === "change" || envChange.type === "add").toBe(true);
      if (envChange.type === "change" || envChange.type === "add") {
        expect(envChange.version).toContain("fsi_watch:");
      }

      await waitFor(
        () =>
          bundleEvents.find(
            (e) => e.path === bundleFile && (e.type === "change" || e.type === "add"),
          ),
        "change event on dist/bundle.js",
      );

      await waitFor(
        () => dirEvents.find((e) => e.path === srcFile && e.type === "change"),
        "change event on main.ts in recursive watcher",
      );

      expect(dirEvents.some((e) => e.path === envFile || e.path === bundleFile)).toBe(false);

      unsubDir();
      expect(watcher.activeRecursiveWatcherCount).toBe(1);
      const unsubDir2 = watcher.subscribe(
        [{ path: repoDir, recursive: true, exclude: [".env", "dist", ".git"] }],
        (ev) => dirEvents.push(ev),
      );
      await new Promise((resolve) => setTimeout(resolve, 160));
      expect(watcher.activeRecursiveWatcherCount).toBe(1);

      unsubDir2();
      unsubEnv();
      unsubBundle();

      await waitFor(
        () =>
          watcher.activeRecursiveWatcherCount === 0 && watcher.activeParentWatcherCount === 0
            ? true
            : undefined,
        "watcher grace close",
      );
    } finally {
      watcher.dispose();
    }
  });

  it("retargets watcher and emits reset when an ancestor symlink changes (#949)", async () => {
    const targetA = path.join(workDir, "target-a");
    const targetB = path.join(workDir, "target-b");
    mkdirSync(path.join(targetA, "packages", "app"), { recursive: true });
    mkdirSync(path.join(targetB, "packages", "app"), { recursive: true });
    writeFileSync(path.join(targetA, "packages", "app", "index.ts"), "export const v = 'a';\n");
    writeFileSync(path.join(targetB, "packages", "app", "index.ts"), "export const v = 'b';\n");

    const linkPath = path.join(workDir, "current");
    symlinkSync(targetA, linkPath);
    const watchedRoot = path.join(linkPath, "packages", "app");

    const watcher = new fsNodeWatcher.NodeFsWatcher({
      getInstanceId: () => "fsi_symlink",
      closeGraceMs: 100,
      debounceMs: 20,
    });

    try {
      const events: NodeWatchEvent[] = [];
      const unsub = watcher.subscribe([{ path: watchedRoot, recursive: true }], (ev) =>
        events.push(ev),
      );

      await new Promise((resolve) => setTimeout(resolve, 80));

      unlinkSync(linkPath);
      symlinkSync(targetB, linkPath);

      const resetEvent = await waitFor(
        () =>
          events.find(
            (e) => e.type === "reset" && e.path === watchedRoot && e.reason === "symlink-retargeted",
          ),
        "symlink-retargeted reset event",
      );
      expect(resetEvent.type).toBe("reset");

      await new Promise((resolve) => setTimeout(resolve, 60));
      const newFileInB = path.join(targetB, "packages", "app", "after-retarget.ts");
      const expectedLogicalPath = path.join(watchedRoot, "after-retarget.ts");
      writeFileSync(newFileInB, "export const ok = true;\n");

      const afterEvent = await waitFor(
        () =>
          events.find(
            (e) => e.path === expectedLogicalPath && (e.type === "add" || e.type === "change"),
          ),
        "post-retarget file event from target-b",
      );
      expect(afterEvent.path).toBe(expectedLogicalPath);

      unsub();
    } finally {
      watcher.dispose();
    }
  });

  it("preserves exclude pattern order in watcher cache keys for negation precedence", async () => {
    const excludeMod = await harness.load<typeof import("../../packages/fs/src/exclude.ts")>(
      "/packages/fs/src/exclude.ts",
    );
    const key1 = excludeMod.excludeCacheKey(["*.log", "!important.log"]);
    const key2 = excludeMod.excludeCacheKey(["!important.log", "*.log"]);
    expect(key1).not.toBe(key2);

    const rules1 = excludeMod.compileExcludeRules(["*.log", "!important.log"]);
    const rules2 = excludeMod.compileExcludeRules(["!important.log", "*.log"]);
    expect(excludeMod.isRelativePathExcluded("important.log", false, rules1)).toBe(false);
    expect(excludeMod.isRelativePathExcluded("important.log", false, rules2)).toBe(true);
  });
});

import { mkdtempSync, realpathSync, watch, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type DiModule = typeof import("../../packages/di/src/index.ts");
type FsNodeModule = typeof import("../../packages/fs-node/src/index.ts");
type WorkspaceNodeModule = typeof import("../../packages/workspace-fs/src/index.ts");

let harness: HarnessModules;
let di: DiModule;
let fsNode: FsNodeModule;
let workspace: WorkspaceNodeModule;
const tempDirs: string[] = [];

beforeAll(async () => {
  harness = await createHarnessModules();
  [di, fsNode, workspace] = await Promise.all([
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<FsNodeModule>("/packages/fs-node/src/index.ts"),
    harness.load<WorkspaceNodeModule>("/packages/workspace-fs/src/index.ts"),
  ]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  await harness.close();
});

function makeDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "harness-workspace-fs-")));
  tempDirs.push(dir);
  return dir;
}

function twoBrowseServices() {
  const scopes = [di.Scope.createRoot({ id: "a" }), di.Scope.createRoot({ id: "b" })];
  for (const scope of scopes) scope.provide(workspace.WorkspaceBrowseService);
  const [a, b] = scopes.map((scope) => scope.get(workspace.WorkspaceBrowseService));
  return { a: a!, b: b!, dispose: () => scopes.forEach((scope) => scope.dispose()) };
}

function twoFsServices() {
  const scopes = [di.Scope.createRoot({ id: "fs-a" }), di.Scope.createRoot({ id: "fs-b" })];
  scopes[0]!.provide(
    fsNode.NodeFsService,
    di.createDescriptor(fsNode.NodeFsService, {
      overrideId: "fsi_state_a",
      watcherCloseGraceMs: 0,
    }),
  );
  scopes[1]!.provide(
    fsNode.NodeFsService,
    di.createDescriptor(fsNode.NodeFsService, {
      overrideId: "fsi_state_b",
      watcherCloseGraceMs: 0,
    }),
  );
  const [a, b] = scopes.map((scope) => scope.get(fsNode.NodeFsService));
  return { a: a!, b: b!, dispose: () => scopes.forEach((scope) => scope.dispose()) };
}

function startWatchCollector(
  service: InstanceType<FsNodeModule["NodeFsService"]>,
  dir: string,
) {
  const events: string[] = [];
  const abort = new AbortController();
  const done = (async () => {
    try {
      for await (const event of service.watch([{ path: dir, recursive: true }], abort.signal)) {
        events.push(event.path);
      }
    } catch {
      // Aborted on unsubscribe.
    }
  })();
  return {
    saw: (name: string) => events.some((p) => p.endsWith(`/${name}`) || p.endsWith(`\\${name}`)),
    stop: async () => {
      abort.abort();
      await done;
    },
  };
}

// FSEvents may drop changes made right after a watcher starts, so keep touching the file.
async function touchUntil(path: string, done: () => boolean): Promise<void> {
  for (let attempt = 0; !done(); attempt++) {
    if (attempt >= 50) throw new Error(`no watch event for ${path}`);
    writeFileSync(path, String(attempt));
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

describe("WorkspaceFsService module state", () => {
  it("keeps a separate gitignore cache per service instance", async () => {
    const dir = makeDir();
    const gitignore = join(dir, ".gitignore");
    // A fixed mtime keeps the rewritten .gitignore indistinguishable to a cache keyed on mtime.
    const mtime = 1_700_000_000;
    writeFileSync(join(dir, "a.txt"), "");
    writeFileSync(join(dir, "b.txt"), "");
    writeFileSync(gitignore, "a.txt\n");
    utimesSync(gitignore, mtime, mtime);
    const { a, b, dispose } = twoBrowseServices();

    const names = async (service: typeof a) =>
      (await service.readDir(dir, dir)).entries.map((entry) => entry.name).sort();

    expect(await names(a)).toEqual([".gitignore", "b.txt"]);
    writeFileSync(gitignore, "b.txt\n");
    utimesSync(gitignore, mtime, mtime);

    expect(await names(a)).toEqual([".gitignore", "b.txt"]);
    expect(await names(b)).toEqual([".gitignore", "a.txt"]);
    dispose();
  });

  it("keeps separate watchers per service and closes one when its last subscriber leaves", async () => {
    const dir = makeDir();
    const probe = watch(dir, { recursive: true }, () => {});
    probe.close();
    const closed = vi.spyOn(Object.getPrototypeOf(probe), "close").mock.contexts;
    const { a, b, dispose } = twoFsServices();
    const a1 = startWatchCollector(a, dir);
    const a2 = startWatchCollector(a, dir);
    const b1 = startWatchCollector(b, dir);

    await touchUntil(
      join(dir, "first.txt"),
      () => a1.saw("first.txt") && a2.saw("first.txt") && b1.saw("first.txt"),
    );

    await a1.stop();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(closed).toHaveLength(0);
    await a2.stop();
    await new Promise((resolve) => setTimeout(resolve, 25));
    const afterA2 = closed.length;
    expect(afterA2).toBeGreaterThan(0);

    await touchUntil(join(dir, "second.txt"), () => b1.saw("second.txt"));
    expect(a1.saw("second.txt") || a2.saw("second.txt")).toBe(false);

    const a3 = startWatchCollector(a, dir);
    await touchUntil(join(dir, "third.txt"), () => a3.saw("third.txt"));

    await a3.stop();
    await b1.stop();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(closed.length).toBeGreaterThanOrEqual(afterA2 * 3);
    expect(new Set(closed).size).toBe(closed.length);
    dispose();
  }, 30_000);
});

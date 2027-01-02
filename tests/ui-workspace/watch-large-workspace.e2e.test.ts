import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterAll, expect, it } from "vite-plus/test";
import { NodeFsService } from "../../packages/fs-node/src/index.ts";
import { WorkspaceBrowseService } from "../../packages/workspace-fs/src/index.ts";

const tempDirs: string[] = [];

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

it("watches large workspaces and reads root entries without exhausting file descriptors", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "harness-large-ws-")));
  tempDirs.push(dir);
  writeFileSync(join(dir, ".gitignore"), "ignored-dir/\n");
  mkdirSync(join(dir, "ignored-dir"));
  for (let i = 0; i < 200; i += 1) {
    const sub = join(dir, "ignored-dir", `sub-${i}`);
    mkdirSync(sub);
    writeFileSync(join(sub, "file.txt"), "x");
  }
  writeFileSync(join(dir, "visible.txt"), "hello\n");

  const browse = new WorkspaceBrowseService();
  const nodeFs = new NodeFsService({ overrideId: "fsi_large_ws", watcherCloseGraceMs: 0 });
  const events: Array<{ type: string; relativePath: string }> = [];
  const abort = new AbortController();
  const watching = (async () => {
    try {
      for await (const event of nodeFs.watch(
        [{ path: dir, recursive: true, exclude: ["ignored-dir"] }],
        abort.signal,
      )) {
        const rel = relative(dir, event.path).replaceAll("\\", "/");
        events.push({ type: event.type, relativePath: rel });
      }
    } catch {
      // Aborted in finally.
    }
  })();

  try {
    const result = await browse.readDir(dir, dir);
    expect(result.entries.map((entry) => entry.name)).toEqual([".gitignore", "visible.txt"]);

    writeFileSync(join(dir, "ignored-dir", "sub-0", "ignored.txt"), "y");
    writeFileSync(join(dir, "created.txt"), "new\n");

    await expect.poll(() => events.some((e) => e.relativePath === "created.txt")).toBe(true);
    expect(events.some((e) => e.relativePath.startsWith("ignored-dir/"))).toBe(false);
  } finally {
    abort.abort();
    await watching;
  }
}, 15_000);

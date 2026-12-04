import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vite-plus/test";
import { WorkspaceFsService } from "../../packages/workspace-fs/src/index.ts";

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

  const fs = new WorkspaceFsService();
  const events: Array<{ type: string; relativePath: string }> = [];
  const unsubscribe = fs.subscribeRoots([dir], (event) => {
    events.push({ type: event.type, relativePath: event.relativePath });
  });

  try {
    const result = await fs.readDir(dir);
    expect(result.entries.map((entry) => entry.name)).toEqual([".gitignore", "visible.txt"]);

    writeFileSync(join(dir, "ignored-dir", "sub-0", "ignored.txt"), "y");
    writeFileSync(join(dir, "created.txt"), "new\n");

    await expect.poll(() => events.some((e) => e.relativePath === "created.txt")).toBe(true);
    expect(events.some((e) => e.relativePath.startsWith("ignored-dir/"))).toBe(false);
  } finally {
    unsubscribe();
  }
}, 15_000);

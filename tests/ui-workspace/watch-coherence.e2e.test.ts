import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterAll, expect, it } from "vite-plus/test";
import { NodeFsService } from "../../packages/fs-node/src/index.ts";

const dirs: string[] = [];
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
function directory() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "harness-watch-coherence-")));
  dirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function startWatch(
  service: NodeFsService,
  roots: readonly string[],
  events: Array<{ type: string; root: string; relativePath: string }>,
) {
  const abort = new AbortController();
  const loop = (async () => {
    try {
      for await (const event of service.watch(
        roots.map((path) => ({ path, recursive: true })),
        abort.signal,
      )) {
        const matchedRoot = roots.find(
          (r) => event.path === r || event.path.startsWith(`${r}/`) || event.path.startsWith(`${r}\\`),
        );
        if (!matchedRoot) continue;
        events.push({
          type: event.type,
          root: matchedRoot,
          relativePath: relative(matchedRoot, event.path).replaceAll("\\", "/"),
        });
      }
    } catch {
      // Aborted on cleanup.
    }
  })();
  return async () => {
    abort.abort();
    await loop;
  };
}

it("recovers an initially missing root while its available sibling keeps updating", async () => {
  const parent = directory();
  const missing = join(parent, "missing");
  const sibling = directory();
  const service = new NodeFsService({ overrideId: "fsi_watch_coherence_1", watcherCloseGraceMs: 0 });
  const events: Array<{ type: string; root: string; relativePath: string }> = [];
  const stop = startWatch(service, [missing, sibling], events);
  try {
    await pause(300);
    writeFileSync(join(sibling, "before.txt"), "before");
    await expect
      .poll(() => events.some((event) => event.root === sibling && event.relativePath === "before.txt"))
      .toBe(true);
    mkdirSync(missing);
    await expect
      .poll(() => events.some((event) => event.root === missing && event.relativePath === ""))
      .toBe(true);
    await pause(300);
    writeFileSync(join(missing, "recovered.txt"), "yes");
    writeFileSync(join(sibling, "after.txt"), "after");
    await expect
      .poll(() => events.some((event) => event.root === missing && event.relativePath === "recovered.txt"))
      .toBe(true);
    await expect
      .poll(() => events.some((event) => event.root === sibling && event.relativePath === "after.txt"))
      .toBe(true);
  } finally {
    await stop();
  }
}, 15_000);

it("debounces each path to its final disk state after create delete recreate", async () => {
  const dir = directory();
  const service = new NodeFsService({ overrideId: "fsi_watch_coherence_2", watcherCloseGraceMs: 0 });
  const events: Array<{ type: string; root: string; relativePath: string }> = [];
  const stop = startWatch(service, [dir], events);
  try {
    await pause(300);
    const target = join(dir, "transient.txt");
    writeFileSync(target, "one");
    await pause(30);
    rmSync(target);
    await pause(30);
    writeFileSync(target, "two");
    await expect
      .poll(() => events.some((event) => event.relativePath === "transient.txt"))
      .toBe(true);
    await pause(300);
    expect(
      events.filter((event) => event.relativePath === "transient.txt").at(-1)?.type,
    ).toMatch(/^(add|change)$/);
    events.length = 0;
    rmSync(target);
    await expect
      .poll(() => events.some((event) => event.relativePath === "transient.txt"))
      .toBe(true);
    expect(events.filter((event) => event.relativePath === "transient.txt").at(-1)?.type).toBe(
      "unlink",
    );
  } finally {
    await stop();
  }
}, 15_000);

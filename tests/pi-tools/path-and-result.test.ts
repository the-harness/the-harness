import { mkdtemp, readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { CwdService } from "../../packages/cwd/src/index.ts";
import { executeEdit } from "../../packages/pi-tools/src/executor/edit.ts";
import { executeRead } from "../../packages/pi-tools/src/executor/read.ts";
import { executeWrite } from "../../packages/pi-tools/src/executor/write.ts";
import { resolvePiPath } from "../../packages/pi-tools/src/path.ts";

describe("pi-tools path resolution and file tool execution", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.();
  });

  it("strips @ prefix, expands ~, and resolves file:// URLs for both string cwd and CwdService", () => {
    const base = resolve("/tmp/pi-path-base");
    const cwdService = new CwdService(base);

    for (const resolver of [base, cwdService]) {
      expect(resolvePiPath("@notes.txt", resolver)).toBe(join(base, "notes.txt"));
      expect(resolvePiPath("@sub/a/../b.txt", resolver)).toBe(join(base, "sub/b.txt"));
      expect(resolvePiPath("~", resolver)).toBe(resolve(homedir()));
      expect(resolvePiPath("~/docs/spec.md", resolver)).toBe(join(homedir(), "docs/spec.md"));
      expect(resolvePiPath("@~/docs/spec.md", resolver)).toBe(join(homedir(), "docs/spec.md"));
      expect(resolvePiPath("~\\docs\\spec.md", resolver)).toBe(resolve(homedir(), "docs\\spec.md"));
      const fileUrl = pathToFileURL(join(base, "url.txt")).href;
      expect(resolvePiPath(fileUrl, resolver)).toBe(join(base, "url.txt"));
      expect(resolvePiPath(`@${fileUrl}`, resolver)).toBe(join(base, "url.txt"));
      expect(resolvePiPath(join(base, "x", "..", "clean.txt"), resolver)).toBe(
        join(base, "clean.txt"),
      );
    }
  });

  it("executes write, edit, and read with @-prefixed paths returning plain ContentBlock[]", async () => {
    const dir = await mkdtemp(join(tmpdir(), "harness-pi-file-res-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));

    const writeBlocks = await executeWrite(dir, {
      path: "@nested/hello.txt",
      content: "alpha\nbeta\n",
    });
    expect(writeBlocks[0]).toMatchObject({ text: "Successfully wrote to @nested/hello.txt" });

    const editBlocks = await executeEdit(dir, {
      path: "@nested/hello.txt",
      edits: [{ oldText: "beta", newText: "BETA" }],
    });
    expect(editBlocks[0]).toMatchObject({
      text: "Successfully replaced 1 block(s) in @nested/hello.txt.",
    });

    const readBlocks = await executeRead(dir, { path: "@nested/hello.txt" });
    expect(readBlocks[0]).toMatchObject({ text: "alpha\nBETA\n" });
    expect(await readFile(join(dir, "nested/hello.txt"), "utf-8")).toBe("alpha\nBETA\n");
  });
});

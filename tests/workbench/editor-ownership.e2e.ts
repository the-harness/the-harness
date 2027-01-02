import { mkdir, mkdtemp, readFile, rm, stat, rename } from "node:fs/promises";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { expect, test } from "./component-fixtures.ts";

test("folder rename preserves protected working copies and saves only the new path", async ({ page }) => {
  const artifacts = join(process.cwd(), "temp/artifacts");
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "editor-ownership-"));
  try {
    await mkdir(join(root, "before"));
    await writeFile(join(root, "before/child.txt"), "original");
    await page.exposeBinding("ownershipFile", async (_, operation, directory, path, content) => {
      const file = join(directory, path);
      if (operation === "rename") return rename(file, join(directory, content));
      if (operation === "write") await writeFile(file, content);
      const info = await stat(file);
      return { content: await readFile(file, "utf8"), mtimeMs: info.mtimeMs, size: info.size, binary: false, tooLarge: false };
    });
    await page.goto("/tests/editor-ownership.fixture.html");
    expect(await page.evaluate(async (root) => {
      const fixture = await import("/tests/editor-ownership.fixture.ts");
      return fixture.renameWorkingCopy(root);
    }, root)).toEqual({ protectedRegistry: true, preserved: true, path: "after/child.txt", saved: "unsaved edit" });
    expect(await readFile(join(root, "after/child.txt"), "utf8")).toBe("unsaved edit");
    await expect(readFile(join(root, "before/child.txt"))).rejects.toThrow();
    expect(await page.evaluate(async (root) => {
      const fixture = await import("/tests/editor-ownership.fixture.ts");
      return fixture.operationGuards(root);
    }, root)).toEqual({ openRejected: true, saveRejected: true });
    expect(await page.evaluate(async (root) => {
      const fixture = await import("/tests/editor-ownership.fixture.ts");
      return fixture.retiredListener(root);
    }, root)).toEqual({ before: 1, after: 0 });
    await expect(readFile(join(root, "after/child.txt"))).rejects.toThrow();
    expect(await readFile(join(root, "final/child.txt"), "utf8")).toBe("unsaved edit");
    await writeFile(join(root, "final/child.txt"), "external update");
    await page.evaluate(async (root) => {
      const fixture = await import("/tests/editor-ownership.fixture.ts");
      fixture.externalChange(root);
    }, root);
    await expect.poll(() => page.evaluate(async () => {
      const fixture = await import("/tests/editor-ownership.fixture.ts");
      return fixture.retirementState();
    })).toEqual({ retired: "unsaved edit", active: "external update" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

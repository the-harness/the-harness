import { mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { expect, test } from "./fixtures.ts";

test("marks an aliased working copy deleted after native unlink", async ({ page }) => {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "editor-watch-root-"));
  const alias = `${root}/../${basename(root)}`;
  const canonicalFile = join(root, "canonical.txt");
  const aliasFile = join(root, "alias.txt");
  try {
    await writeFile(canonicalFile, "original canonical");
    await writeFile(aliasFile, "original alias");
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Open command palette" })).toBeVisible();
    const initial = await page.evaluate(async ([root, alias]) => {
      const { openWorkingCopies } = await import("/tests/editor-watch-source-root.fixture.ts");
      return openWorkingCopies(root, alias);
    }, [root, alias] as const);
    expect(initial).toEqual({
      canonical: "original canonical",
      aliased: "original alias",
      aliasPath: `${alias}/alias.txt`,
      canonicalDeleted: false,
      aliasDeleted: false,
    });

    const readWorkingCopies = () => page.evaluate(async () => {
      const { workingCopies } = await import("/tests/editor-watch-source-root.fixture.ts");
      return workingCopies();
    });
    await unlink(canonicalFile);
    await expect.poll(async () => (await readWorkingCopies()).canonicalDeleted).toBe(true);
    await unlink(aliasFile);
    await expect.poll(readWorkingCopies).toEqual({
      canonical: "original canonical",
      aliased: "original alias",
      aliasPath: `${alias}/alias.txt`,
      canonicalDeleted: true,
      aliasDeleted: true,
    });
    const notifications = await page.evaluate(async () => {
      const { aliasNotifications } = await import("/tests/editor-watch-source-root.fixture.ts");
      return aliasNotifications();
    });
    expect(notifications).toContainEqual({ eventPath: aliasFile, sourceRoot: alias });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

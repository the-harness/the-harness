import { mkdir, mkdtemp, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

test("marks an aliased working copy deleted after native unlink", async ({ page }) => {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "editor-watch-root-"));
  const alias = `${root}-alias`;
  await symlink(root, alias);
  const canonicalFile = join(root, "canonical.txt");
  const aliasFile = join(root, "alias.txt");
  const aliasedFilePath = join(alias, "alias.txt");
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
      aliasPath: aliasedFilePath,
      canonicalDeleted: false,
      aliasDeleted: false,
    });

    const readWorkingCopies = () => page.evaluate(async () => {
      const { workingCopies } = await import("/tests/editor-watch-source-root.fixture.ts");
      return workingCopies();
    });
    // Allow debounced FsService.watch subscriptions to attach before unlinking on disk.
    await page.waitForTimeout(300);
    await unlink(canonicalFile);
    await expect.poll(async () => (await readWorkingCopies()).canonicalDeleted).toBe(true);
    await unlink(aliasFile);
    await expect.poll(readWorkingCopies).toEqual({
      canonical: "original canonical",
      aliased: "original alias",
      aliasPath: aliasedFilePath,
      canonicalDeleted: true,
      aliasDeleted: true,
    });
    const readNotifications = () => page.evaluate(async () => {
      const { aliasNotifications } = await import("/tests/editor-watch-source-root.fixture.ts");
      return aliasNotifications();
    });
    await expect.poll(readNotifications).toContainEqual({ eventPath: aliasedFilePath });
  } finally {
    await rm(alias, { force: true });
    await rm(root, { recursive: true, force: true });
  }
});

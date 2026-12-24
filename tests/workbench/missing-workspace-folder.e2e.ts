import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { captureBrowserErrors } from "../helpers/browser-errors.ts";
import { expect, test } from "./fixtures.ts";

const fixture = "/tests/app-workspace.fixture.ts";

test("a workspace folder deleted from disk loads without errors", async ({ page }) => {
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "missing-workspace-folder-"));
  writeFileSync(join(root, "present.txt"), "present\n");
  try {
    await page.goto("/");
    await expect(page.getByText("Search commands", { exact: true })).toBeVisible();
    await page.evaluate(async ({ fixture, root }) => (await import(fixture)).addRoot(root), {
      fixture,
      root,
    });
    await expect(page.getByText("present.txt", { exact: true })).toBeVisible();
    rmSync(root, { recursive: true, force: true });

    const errors = await captureBrowserErrors(page);
    await page.reload();
    await expect(page.getByText("Search commands", { exact: true })).toBeVisible();
    await expect
      .poll(() => page.evaluate(async (fixture) => (await import(fixture)).activeRoots(), fixture))
      .toContain(root);
    const explorer = page.getByRole("tree", { name: "Explorer" });
    await expect(explorer.getByText(basename(root), { exact: true })).toBeVisible();
    await expect(explorer.getByTitle(`${root}\n`, { exact: false })).toHaveCount(1);
    await expect(explorer.getByText("Loading...", { exact: true })).toHaveCount(0);
    await page.waitForTimeout(2_000);
    expect(await errors()).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

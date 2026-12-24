import { expect, test, type Page } from "./fixtures.ts";

const evidence = process.env.HARNESS_UX_EVIDENCE;
test.setTimeout(60_000);
if (process.env.HARNESS_UX_NARROW) test.use({ viewport: { width: 360, height: 640 } });
async function shot(page: Page, name: string) {
  if (evidence) await page.screenshot({ path: `${evidence}/${name}.png` });
}

test("file picker disables stale rows and folder additions while a new path is pending", async ({ page }) => {
  await page.goto("/tests/file-picker-path-owner.fixture.html");
  await page.evaluate(async () => (await import("/tests/file-picker-path-owner.fixture.ts")).openPicker());
  const dialog = page.getByRole("dialog", { name: "Open", exact: true });
  const path = dialog.getByRole("combobox", { name: "Path", exact: true });
  const file = dialog.getByRole("option", { name: "workspace-file.txt", exact: true });
  await expect(file).toBeVisible();
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1_000));
  await path.fill("/another/workspace-file.txt");
  await shot(page, "picker-pending-path");
  await expect(file).toBeDisabled();
  await file.dispatchEvent("keydown", { key: "Enter", bubbles: true });
  await expect(page.getByLabel("Picker result", { exact: true })).toHaveText("Pending");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.evaluate(async () => (await import("/tests/file-picker-path-owner.fixture.ts")).openPicker("directory"));
  await expect(dialog.getByRole("option", { name: "child", exact: true })).toBeVisible();
  await dialog.getByRole("combobox", { name: "Path", exact: true }).fill("/another/");
  await expect(dialog.getByRole("button", { name: 'Add "workspace"', exact: true })).toBeDisabled();
  await dialog.getByRole("combobox", { name: "Path", exact: true }).press("Tab");
  await expect(dialog.getByRole("button", { name: 'Add "another"', exact: true })).toBeEnabled();
});

test("file picker ignores an obsolete directory response while a newer draft is pending", async ({ page }) => {
  await page.goto("/tests/file-picker-path-owner.fixture.html");
  await page.evaluate(async () => (await import("/tests/file-picker-path-owner.fixture.ts")).openPicker());
  const dialog = page.getByRole("dialog", { name: "Open", exact: true });
  const path = dialog.getByRole("combobox", { name: "Path", exact: true });
  await expect(dialog.getByRole("option", { name: "workspace-file.txt", exact: true })).toBeVisible();
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1_000));
  await page.evaluate(async () => (await import("/tests/file-picker-path-owner.fixture.ts")).holdNextListing());
  await path.fill("/alpha/");
  await page.clock.fastForward(180);
  await expect.poll(() => page.evaluate(async () => (await import("/tests/file-picker-path-owner.fixture.ts")).heldListingCount())).toBe(1);
  await path.fill("/beta/");
  await page.evaluate(async () => (await import("/tests/file-picker-path-owner.fixture.ts")).releaseListing());
  await expect(dialog.getByRole("listbox")).toHaveAttribute("aria-busy", "false");
  await shot(page, "picker-obsolete-response");
  await expect(dialog.getByRole("option", { name: "alpha-file.txt", exact: true })).toHaveCount(0);
  await page.clock.fastForward(180);
  await expect(dialog.getByRole("option", { name: "beta-file.txt", exact: true })).toBeVisible();
  await expect(path).toHaveValue("/beta/");
});

test("multi-directory picker confirms a directly typed path instead of the previous directory", async ({ page }) => {
  await page.goto("/tests/file-picker-path-owner.fixture.html");
  await page.evaluate(async () => (await import("/tests/file-picker-path-owner.fixture.ts")).openPicker("directory"));
  const dialog = page.getByRole("dialog", { name: "Open", exact: true });
  await expect(dialog.getByRole("option", { name: "child", exact: true })).toBeVisible();
  await dialog.getByRole("combobox", { name: "Path", exact: true }).fill("/workspace/child");
  await dialog.getByRole("button", { name: "Open (1)", exact: true }).click();
  await expect(page.getByLabel("Picker result", { exact: true })).toHaveText("/workspace/child");

  await page.evaluate(async () => (await import("/tests/file-picker-path-owner.fixture.ts")).openPicker("directory"));
  await expect(dialog.getByRole("option", { name: "child", exact: true })).toBeVisible();
  await dialog.getByRole("combobox", { name: "Path", exact: true }).fill("/another/project");
  await dialog.getByRole("button", { name: "Open (1)", exact: true }).click();
  await expect(page.getByLabel("Picker result", { exact: true })).toHaveText("/another/project");
});

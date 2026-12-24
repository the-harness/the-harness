import { expect, test } from "./fixtures.ts";

test.use({ webServerFromWorkspaceRoot: true });

const fixture = "/tests/file-picker-lifetime.fixture.ts";

test("mounted picker and native launch survive picker replacement without stale ownership", async ({ page }) => {
  const root = "/workspace";
  const nested = "/workspace/nested";
  await page.goto("/tests/file-picker-lifetime.fixture.html");
  await page.evaluate(async (fixture) => (await import(fixture)).startOwnedPicker(), fixture);
  await expect(page.getByRole("dialog", { name: "Old picker", exact: true })).toBeVisible();
  expect(await page.evaluate(async (fixture) => (await import(fixture)).replacePicker(), fixture)).toBe(true);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await page.evaluate(async (fixture) => (await import(fixture)).staleRequest(), fixture)).toBe(true);
  await page.evaluate(async (fixture) => (await import(fixture)).openReplacement(), fixture);
  const replacement = page.getByRole("dialog", { name: "Replacement", exact: true });
  await expect(replacement).toBeVisible();
  await page.evaluate(async (fixture) => (await import(fixture)).settleObsolete(), fixture);
  expect(await page.evaluate(async (fixture) => (await import(fixture)).hasReplacement(), fixture)).toBe(true);
  await expect(replacement).toBeVisible();
  await replacement.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.locator(".files-panel").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Open Folder…", exact: true }).click();
  const native = page.getByRole("dialog", { name: "Open Folder", exact: true });
  await expect(native).toBeVisible();
  await expect(native.getByRole("listbox")).toHaveAttribute("aria-busy", "false");
  await native.getByRole("combobox", { name: "Path", exact: true }).fill(root);
  await native.getByRole("option", { name: "workspace", exact: true }).click();
  await native.getByRole("option", { name: "nested", exact: true }).click();
  await expect(native.getByRole("navigation", { name: "Path breadcrumbs" }).getByText("nested", { exact: true })).toBeVisible();
  await native.getByRole("button", { name: "Open Folder", exact: true }).click();
  await expect(native).toHaveCount(0);
  await expect(page.getByRole("treeitem", { name: `nested, ${nested}`, exact: true })).toBeVisible();
});

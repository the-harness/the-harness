import { expect, test, type Page } from "./fixtures.ts";

test.setTimeout(30_000);
async function mount(page: Page, scenario = "normal") {
  await page.goto("/tests/explorer-interactions.fixture.html");
  await page.evaluate(async (scenario) => (await import("/tests/explorer-interactions.fixture.ts")).mountExplorer(scenario), scenario);
}
async function shot(page: Page, name: string) {
  if (process.env.HARNESS_UX_EVIDENCE) await page.screenshot({ path: `${process.env.HARNESS_UX_EVIDENCE}/${name}.png` });
}

test("Explorer exposes directory read failures beside their folder", async ({ page }) => {
  await mount(page, "nested-error");
  await page.locator('[data-id$=":restricted"]').click();
  await expect.poll(() => page.evaluate(async () => (await import("/tests/explorer-interactions.fixture.ts")).readRequests())).toContain("restricted");
  await shot(page, "explorer-folder-error");
  await expect(page.getByText("Permission denied: this folder cannot be read.", { exact: true })).toBeVisible();
  await page.evaluate(async () => (await import("/tests/explorer-interactions.fixture.ts")).recover());
  await page.getByText("Permission denied: this folder cannot be read.", { exact: true }).hover();
  await page.getByRole("button", { name: "Retry loading folder", exact: true }).click();
  await expect(page.getByText("Permission denied: this folder cannot be read.", { exact: true })).toBeHidden();
});

test("Explorer retries a recovered directory when it is expanded again", async ({ page }) => {
  await mount(page, "error");
  const root = page.locator('[data-id^="root:"][data-id*="/project"]');
  await root.click();
  await page.evaluate(async () => (await import("/tests/explorer-interactions.fixture.ts")).recover());
  await root.click();
  await shot(page, "explorer-folder-retry");
  await expect(page.getByRole("treeitem", { name: "alpha.txt", exact: true })).toBeVisible();
});

test("Explorer discloses truncated directory listings", async ({ page }) => {
  await mount(page, "truncated");
  await shot(page, "explorer-truncated");
  await expect(page.getByText(/Showing first \d+ entries/)).toBeVisible();
});

test("Explorer retains a failed creation draft and associates its error", async ({ page }) => {
  await mount(page, "edit-error");
  await page.getByRole("button", { name: "New Folder", exact: true }).click();
  const input = page.getByRole("textbox", { name: "New folder name", exact: true });
  await input.fill("draft-folder");
  await input.press("Enter");
  await shot(page, "explorer-create-error");
  await expect(input).toHaveValue("draft-folder");
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(input).toBeFocused();
  await page.evaluate(async () => (await import("/tests/explorer-interactions.fixture.ts")).recover());
  await input.press("Enter");
  await expect(page.getByRole("treeitem", { name: "draft-folder", exact: true })).toBeVisible();
});

test("Explorer restores selection and focus to a renamed file", async ({ page }) => {
  await mount(page);
  const tree = page.getByRole("tree", { name: "Explorer", exact: true });
  await tree.getByRole("treeitem", { name: "alpha.txt", exact: true }).click();
  await tree.press("F2");
  await page.getByRole("textbox", { name: "Rename to", exact: true }).fill("renamed.txt");
  await page.getByRole("textbox", { name: "Rename to", exact: true }).press("Enter");
  const renamed = tree.getByRole("treeitem", { name: "renamed.txt", exact: true });
  await expect(renamed).toBeVisible();
  await shot(page, "explorer-rename-focus");
  await expect(renamed).toHaveAttribute("aria-selected", "true");
  await expect(tree).toHaveAttribute("aria-activedescendant", (await renamed.getAttribute("id"))!);
  await shot(page, "explorer-rename-focus");
});

test("Explorer reveals newly created nested folders", async ({ page }) => {
  await mount(page);
  await page.getByRole("button", { name: "New Folder", exact: true }).click();
  const input = page.getByRole("textbox", { name: "New folder name", exact: true });
  await input.fill("parent/child");
  await input.press("Enter");
  await shot(page, "explorer-nested-create");
  const child = page.getByRole("treeitem", { name: "child", exact: true });
  await expect(child).toBeVisible();
  await expect(child).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("treeitem", { name: "parent", exact: true })).toHaveAttribute("aria-expanded", "true");
  await shot(page, "explorer-nested-create");
});

test("Explorer exposes refresh progress while its listing is pending", async ({ page }) => {
  await mount(page);
  await page.evaluate(async () => (await import("/tests/explorer-interactions.fixture.ts")).holdRead());
  await page.getByRole("button", { name: "Refresh Explorer", exact: true }).click();
  await shot(page, "explorer-refresh-progress");
  await expect(page.locator(".vc-tree-root")).toHaveAttribute("aria-busy", "true");
  await page.evaluate(async () => (await import("/tests/explorer-interactions.fixture.ts")).releaseRead());
  await expect(page.locator(".vc-tree-root")).toHaveAttribute("aria-busy", "false");
});

test("Explorer expands folders without Loading placeholder rows and delays slow-load indicators", async ({ page }) => {
  await mount(page);
  await page.evaluate(async () => (await import("/tests/explorer-interactions.fixture.ts")).holdRead());
  const folder = page.locator('[data-id$=":sub"]');
  await folder.click();
  await expect.poll(() => page.evaluate(async () => (await import("/tests/explorer-interactions.fixture.ts")).readRequests())).toContain("sub");
  await expect(page.getByText("Loading...", { exact: true })).toHaveCount(0);
  await expect(page.getByText("...", { exact: true })).toHaveCount(0);
  await expect(folder.locator(".vc-twistie-loading")).toBeVisible();
  await expect(page.getByRole("progressbar", { name: "Loading files" })).toBeVisible();
  await page.evaluate(async () => (await import("/tests/explorer-interactions.fixture.ts")).releaseRead());
  await expect(folder.locator(".vc-twistie-loading")).toHaveCount(0);
  await expect(page.getByRole("progressbar", { name: "Loading files" })).toHaveCount(0);
  await expect(page.getByRole("treeitem", { name: "inside.txt", exact: true })).toBeVisible();
});

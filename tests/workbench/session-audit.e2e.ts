import { expect, test } from "./component-fixtures.ts";

test.setTimeout(90_000);

test("streamed search layers preserve the user's collapsed conversation", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/session-audit.fixture.ts");
  await expect(page.getByRole("searchbox")).toBeVisible({ timeout: 60_000 });
  await page.evaluate(() => (window as any).audit.search.search(true));
  const row = page.getByRole("button", { name: "First conversation", exact: true });
  await expect(row).toHaveAttribute("aria-expanded", "true");
  await row.click();
  await expect(row).toHaveAttribute("aria-expanded", "false");
  await page.evaluate(() => (window as any).audit.releaseStream());
  await expect.poll(() => page.evaluate(() => (window as any).audit.search.searching.value)).toBe(false);
  await expect(row).toHaveAttribute("aria-expanded", "false");
});

test("stopping a pending search page prevents it adding conversations", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/session-audit.fixture.ts");
  await expect(page.getByRole("searchbox")).toBeVisible({ timeout: 60_000 });
  await page.evaluate(() => (window as any).audit.paginate());
  await page.getByRole("button", { name: "Show more conversations…" }).click();
  await page.getByRole("searchbox").press("Escape");
  await page.evaluate(() => (window as any).audit.resolvePage());
  await page.waitForTimeout(30);
  await expect(page.getByText("Third conversation", { exact: true })).toHaveCount(0);
});

test("a successful page retry removes its previous error", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/session-audit.fixture.ts");
  await expect(page.getByRole("searchbox")).toBeVisible({ timeout: 60_000 });
  await page.evaluate(() => (window as any).audit.paginate());
  await page.getByRole("button", { name: "Show more conversations…" }).click();
  await page.evaluate(() => (window as any).audit.rejectPage());
  await expect(page.getByText("Page temporarily unavailable", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Show more conversations…" }).click();
  await page.evaluate(() => (window as any).audit.resolvePage());
  await expect(page.getByText("Third conversation", { exact: true })).toBeVisible();
  await expect(page.getByText("Page temporarily unavailable", { exact: true })).toHaveCount(0);
});

test("dismissing a focused result moves focus to the next result", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/session-audit.fixture.ts");
  await expect(page.getByRole("searchbox")).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "First conversation", exact: true }).focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Dismiss", exact: true }).first()).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Second conversation", exact: true })).toBeFocused();
});

test("workspace filters include conversations in the default workspace", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/session-audit.fixture.ts");
  await expect(page.getByRole("searchbox")).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Toggle Search Details", exact: true }).click();
  await page.getByRole("combobox", { name: "Workspace filter", exact: true }).click();
  await expect(page.getByRole("option", { name: "Default", exact: true })).toBeVisible();
});

test("invalid regex is associated with the search input", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/session-audit.fixture.ts");
  await expect(page.getByRole("searchbox")).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Use Regular Expression", exact: true }).click();
  const input = page.getByRole("searchbox");
  await input.fill("[");
  const error = page.getByRole("alert");
  await expect(error).toBeVisible();
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(input).toHaveAttribute("aria-describedby", (await error.getAttribute("id"))!);
});


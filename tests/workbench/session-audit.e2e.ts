import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "./fixtures.ts";

test.setTimeout(90_000);

async function capture(page: Page, name: string) {
  const dir = process.env.SESSION_AUDIT_EVIDENCE;
  if (dir) { await mkdir(dir, { recursive: true }); await page.screenshot({ path: `${dir}/${name}.png` }); }
}

test("streamed search layers preserve the user's collapsed conversation", async ({ page }) => {
  await page.goto("/tests/session-audit.fixture.html");
  await expect(page.getByRole("searchbox")).toBeVisible({ timeout: 60_000 });
  await page.evaluate(() => (window as any).audit.search.search(true));
  const row = page.getByRole("button", { name: "First conversation", exact: true });
  await expect(row).toHaveAttribute("aria-expanded", "true");
  await row.click();
  await expect(row).toHaveAttribute("aria-expanded", "false");
  await page.evaluate(() => (window as any).audit.releaseStream());
  await expect.poll(() => page.evaluate(() => (window as any).audit.search.searching.value)).toBe(false);
  await capture(page, "collapse-stream");
  await expect(row).toHaveAttribute("aria-expanded", "false");
});

test("stopping a pending search page prevents it adding conversations", async ({ page }) => {
  await page.goto("/tests/session-audit.fixture.html");
  await expect(page.getByRole("searchbox")).toBeVisible({ timeout: 60_000 });
  await page.evaluate(() => (window as any).audit.paginate());
  await page.getByRole("button", { name: "Show more conversations…" }).click();
  await page.getByRole("searchbox").press("Escape");
  await page.evaluate(() => (window as any).audit.resolvePage());
  await page.waitForTimeout(30);
  await capture(page, "cancel-page");
  await expect(page.getByText("Third conversation", { exact: true })).toHaveCount(0);
});

test("a successful page retry removes its previous error", async ({ page }) => {
  await page.goto("/tests/session-audit.fixture.html");
  await expect(page.getByRole("searchbox")).toBeVisible({ timeout: 60_000 });
  await page.evaluate(() => (window as any).audit.paginate());
  await page.getByRole("button", { name: "Show more conversations…" }).click();
  await page.evaluate(() => (window as any).audit.rejectPage());
  await expect(page.getByText("Page temporarily unavailable", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Show more conversations…" }).click();
  await page.evaluate(() => (window as any).audit.resolvePage());
  await expect(page.getByText("Third conversation", { exact: true })).toBeVisible();
  await capture(page, "page-retry");
  await expect(page.getByText("Page temporarily unavailable", { exact: true })).toHaveCount(0);
});

test("dismissing a focused result moves focus to the next result", async ({ page }) => {
  await page.goto("/tests/session-audit.fixture.html");
  await expect(page.getByRole("searchbox")).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "First conversation", exact: true }).focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Dismiss", exact: true }).first()).toBeFocused();
  await page.keyboard.press("Enter");
  await capture(page, "dismiss-focus");
  await expect(page.getByRole("button", { name: "Second conversation", exact: true })).toBeFocused();
});

test("workspace filters include conversations in the default workspace", async ({ page }) => {
  await page.goto("/tests/session-audit.fixture.html");
  await expect(page.getByRole("searchbox")).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Toggle Search Details", exact: true }).click();
  await page.getByRole("combobox", { name: "Workspace filter", exact: true }).click();
  await capture(page, "default-workspace");
  await expect(page.getByRole("option", { name: "Default", exact: true })).toBeVisible();
});

test("invalid regex is associated with the search input", async ({ page }) => {
  await page.goto("/tests/session-audit.fixture.html");
  await expect(page.getByRole("searchbox")).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Use Regular Expression", exact: true }).click();
  const input = page.getByRole("searchbox");
  await input.fill("[");
  const error = page.getByRole("alert");
  await expect(error).toBeVisible();
  await capture(page, "regex-invalid");
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(input).toHaveAttribute("aria-describedby", (await error.getAttribute("id"))!);
});


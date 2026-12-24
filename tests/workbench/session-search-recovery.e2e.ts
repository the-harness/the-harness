import { mkdir } from "node:fs/promises";
import { expect, test } from "./fixtures.ts";

test("new searches remove unrelated results immediately", async ({ page }) => {
  await page.goto("/tests/session-search-recovery.fixture.html");
  const input = page.getByRole("searchbox");
  await expect(page.getByText("Original matching message")).toBeVisible();
  await input.fill("unrelated");
  await capture(page, "new-query");
  await expect(page.getByText("Original matching message")).toHaveCount(0);
});
test("invalid regular expressions hide previous results", async ({ page }) => {
  await page.goto("/tests/session-search-recovery.fixture.html");
  const input = page.getByRole("searchbox");
  await page.getByRole("button", { name: "Use Regular Expression", exact: true }).click();
  await input.fill("[");
  await capture(page, "invalid-regex");
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByText("Original matching message")).toHaveCount(0);
});
for (const outcome of ["resolveHits", "rejectHits"] as const) {
  test(`old-query hit ${outcome} cannot change a new search`, async ({ page }) => {
    await page.goto("/tests/session-search-recovery.fixture.html");
    await page.getByRole("button", { name: "Show more matches…" }).click();
    await page.getByRole("searchbox").fill("different");
    await page.evaluate(() => { const r = (window as any).recovery; r.search.results.value = [{ sessionId: "conversation", workspaceId: "default", title: "New query conversation", topHits: [], hasMoreHits: true }]; r.search.expandedSessionIds.value = ["conversation"]; });
    await page.evaluate((outcome) => (window as any).recovery[outcome](), outcome);
    await page.waitForTimeout(50);
    await capture(page, outcome);
    await expect(page.getByText(/STALE/)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Show more matches…" })).toBeVisible();
  });
}
test("failed extra hits remain retryable", async ({ page }) => {
  await page.goto("/tests/session-search-recovery.fixture.html");
  await page.getByRole("button", { name: "Show more matches…" }).click();
  await page.evaluate(() => (window as any).recovery.rejectHits());
  await expect(page.getByText("STALE request failed")).toBeVisible();
  await capture(page, "retry");
  await expect(page.getByRole("button", { name: "Show more matches…" })).toBeEnabled();
});
test("dismissed streaming result stays dismissed", async ({ page }) => {
  await page.goto("/tests/session-search-recovery.fixture.html");
  await expect(page.getByText("Original matching message")).toBeVisible();
  await page.evaluate(() => (window as any).recovery.search.search(true));
  await page.waitForTimeout(50);
  await page.getByRole("button", { name: "Recovery conversation", exact: true }).hover();
  await page.getByRole("button", { name: "Dismiss", exact: true }).click();
  await page.evaluate(() => (window as any).recovery.releaseStream());
  await page.waitForTimeout(50);
  await capture(page, "dismiss");
  await expect(page.getByText("Recovery conversation")).toHaveCount(0);
});
test("additional conversations can be loaded without a scrolling viewport", async ({ page }) => {
  await page.goto("/tests/session-search-recovery.fixture.html");
  await expect(page.getByText("Original matching message")).toBeVisible();
  await page.evaluate(() => (window as any).recovery.paginate());
  await capture(page, "pagination");
  const more = page.getByRole("button", { name: "Show more conversations…" });
  await expect(more).toBeVisible();
  await more.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Second page conversation")).toBeVisible();
});
async function capture(page: import("@playwright/test").Page, name: string) {
  const dir = process.env.SEARCH_RECOVERY_EVIDENCE;
  if (dir) { await mkdir(dir, { recursive: true }); await page.screenshot({ path: `${dir}/${name}.png` }); }
}

import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "./fixtures.ts";

test.setTimeout(90_000);

async function capture(page: Page, name: string) {
  const dir = process.env.SESSION_AUDIT_EVIDENCE;
  if (dir) { await mkdir(dir, { recursive: true }); await page.screenshot({ path: `${dir}/${name}.png` }); }
}

test("permanently deleting the focused archived conversation recovers filter focus", async ({ page }) => {
  await page.goto("/tests/session-audit.fixture.html?archive");
  await page.getByRole("button", { name: "Delete permanently", exact: true }).press("Enter");
  await expect(page.getByText("No archived conversations.", { exact: true })).toBeVisible();
  await capture(page, "archive-delete-focus");
  await expect(page.getByRole("searchbox")).toBeFocused();
});

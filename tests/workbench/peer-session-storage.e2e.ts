import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "./fixtures.ts";

async function capture(page: Page, name: string): Promise<void> {
  const directory = process.env.HARNESS_PEER_EVIDENCE;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: join(directory, `${name}.png`), animations: "disabled" });
}

test("a confirmed conversation does not return as a local draft after peer removal", async ({ page }) => {
  await page.goto("/tests/peer-session-storage.fixture.html");
  await page.getByRole("button", { name: "New conversation", exact: true }).click();
  await expect(page.getByRole("heading", { name: "New conversation", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Confirm creation", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Saved conversation", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Remove from peer", exact: true }).click();
  await capture(page, "confirmed-draft");
  await expect(page.getByRole("heading", { name: "Welcome", exact: true })).toBeVisible();
});

test("restoring a peer-removed conversation loads its current history", async ({ page }) => {
  await page.goto("/tests/peer-session-storage.fixture.html?existing");
  await expect(page.getByText("Before peer removal", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Remove from peer", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Welcome", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Restore from peer", exact: true }).click();
  await capture(page, "restored-history");
  await expect(page.getByText("After peer restore", { exact: true })).toBeVisible();
  await expect(page.getByText("Before peer removal", { exact: true })).toHaveCount(0);
});

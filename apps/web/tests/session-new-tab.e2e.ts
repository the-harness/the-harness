import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, waitForWorkbench } from "../../../tests/workbench/fixtures.ts";

test("Open in new tab preserves the primary conversation and opens a reusable secondary tab", async ({ page }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  await page.getByRole("button", { name: "Open command palette", exact: true }).press("ControlOrMeta+n");
  const composer = page.getByRole("textbox", { name: "Message Harness", exact: true });
  await composer.fill("Tab routing check");
  await composer.press("Enter");
  await expect(page.getByRole("region", { name: "Messages", exact: true }))
    .toContainText("Processed: Tab routing check");
  await page.getByRole("button", { name: "Stop response", exact: true }).click();
  await composer.fill("/title Retained conversation");
  await composer.press("Enter");
  const row = page.getByRole("treeitem", { name: /^Retained conversation,/ });
  await expect(row).toBeVisible();
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Open in new tab", exact: true }).click();
  const tabs = page.locator('.workbench-tab[title="Retained conversation"]');
  try {
    await expect(tabs).toHaveCount(2);
  } finally {
    const directory = process.env.HARNESS_UX_EVIDENCE;
    if (directory) {
      mkdirSync(directory, { recursive: true });
      await page.screenshot({ path: join(directory, "open-conversation-tab.png"), animations: "disabled" });
    }
  }
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Open in new tab", exact: true }).click();
  await expect(tabs).toHaveCount(2);
  await tabs.first().click();
  await expect(page.getByRole("region", { name: "Messages", exact: true }))
    .toContainText("Tab routing check");
  await composer.fill("/side");
  await composer.press("Enter");
  const sidePanel = page.locator(".dv-active-group .chat-panel[data-chat-tab-id]");
  const sideTabId = await sidePanel.getAttribute("data-chat-tab-id");
  expect(sideTabId).toBeTruthy();
  const sideSessionId = await page.evaluate(async (tabId) =>
    (await import("/tests/sidechat.fixture.ts")).sessionForTab(tabId), sideTabId!);
  await page.locator(`.workbench-tab[data-tab-id="${sideTabId}"]`)
    .getByRole("button", { name: "Close Side chat", exact: true }).click();
  const sideRow = page.locator(`.vc-tree-row[data-id="${sideSessionId}"]`);
  await sideRow.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Open in new tab", exact: true }).click();
  const sideTab = page.getByRole("tab", { name: "Side chat", exact: true });
  await expect(sideTab).toBeVisible();
  const mainGroup = page.locator(".dv-groupview").filter({ has: tabs.first() });
  await expect(mainGroup.getByRole("tab", { name: "Side chat", exact: true })).toHaveCount(0);
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete conversation…", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(tabs).toHaveCount(0);
  await expect(sideTab).toHaveCount(0);
  await page.reload();
  await expect(page.locator("#app[data-v-app] .app-shell")).toBeVisible();
  await expect(row).toHaveCount(0);
});

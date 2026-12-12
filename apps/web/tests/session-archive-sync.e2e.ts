import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, waitForWorkbench } from "../../../tests/workbench/fixtures.ts";

test("an already open archive panel receives a conversation archived in another window", async ({ page, context }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  await page.getByRole("button", { name: "Open command palette", exact: true }).press("ControlOrMeta+n");
  const composer = page.getByRole("textbox", { name: "Message Harness", exact: true });
  await composer.fill("Archive sync check");
  await composer.press("Enter");
  await expect(page.getByRole("region", { name: "Messages", exact: true }))
    .toContainText("Processed: Archive sync check");
  await page.getByRole("button", { name: "Stop response", exact: true }).click();
  await composer.fill("/title Archive sync check");
  await composer.press("Enter");
  const session = page.getByRole("treeitem", { name: /^Archive sync check,/ });
  await expect(session).toBeVisible();

  const archivedPage = await context.newPage();
  await archivedPage.goto("/");
  await waitForWorkbench(archivedPage);
  await archivedPage.getByRole("button", { name: "Manage", exact: true }).click();
  await archivedPage.getByRole("menuitem", { name: "Archived Conversations", exact: true }).click();
  await expect(archivedPage.getByText("No archived conversations.", { exact: true })).toBeVisible();

  await session.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Archive conversation…", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Archive", exact: true }).click();
  await expect(session).toHaveCount(0);
  try {
    await expect(archivedPage.locator(".archived-row").filter({ hasText: "Archive sync check" }))
      .toBeVisible({ timeout: 5000 });
  } finally {
    const directory = process.env.HARNESS_UX_EVIDENCE;
    if (directory) {
      mkdirSync(directory, { recursive: true });
      await archivedPage.screenshot({ path: join(directory, "archive-live-sync.png"), animations: "disabled" });
    }
  }
  await archivedPage.locator(".archived-row").filter({ hasText: "Archive sync check" })
    .getByRole("button", { name: "Restore", exact: true }).click();
  await expect(archivedPage.getByText("No archived conversations.", { exact: true })).toBeVisible();
  await archivedPage.close();
  await session.click();
  await expect(page.getByRole("region", { name: "Messages", exact: true }))
    .toContainText("Archive sync check");
  await composer.fill("Continue restored session");
  await composer.press("Enter");
  await expect(page.getByRole("region", { name: "Messages", exact: true }))
    .toContainText("Processed: Continue restored session");
  await page.getByRole("button", { name: "Stop response", exact: true }).click();
});

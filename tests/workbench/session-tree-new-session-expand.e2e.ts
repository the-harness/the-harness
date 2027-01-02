import { mkdir } from "node:fs/promises";
import { expect, test, waitForWorkbench } from "./fixtures.ts";

test("clicking New session under another workspace does not expand a collapsed parent session", async ({
  page,
}, testInfo) => {
  const folder = testInfo.outputPath("harness");
  await mkdir(folder, { recursive: true });

  await page.goto("/");
  await waitForWorkbench(page);
  await expect(page.getByRole("contentinfo", { name: "Status Bar", exact: true })).toContainText(
    "Connected",
  );

  // Create a parent conversation in Scratch and send a turn so /side works.
  await page
    .getByRole("button", { name: "Open command palette", exact: true })
    .press("ControlOrMeta+n");
  const composer = page.getByRole("textbox", { name: "Message Harness", exact: true });
  await composer.fill("Hello");
  await composer.press("Enter");
  await expect(page.getByRole("region", { name: "Messages", exact: true })).toContainText(
    "Processed: Hello",
  );
  await page.getByRole("button", { name: "Stop response", exact: true }).click();
  await composer.fill("/title Hello");
  await composer.press("Enter");

  const tree = page.getByRole("tree", { name: "Sessions", exact: true });
  const parentRow = tree.getByRole("treeitem", { name: /^Hello,/ });
  await expect(parentRow).toBeVisible();
  const parentId = await parentRow.getAttribute("data-id");
  expect(parentId).toBeTruthy();

  // Create a second workspace named "harness".
  await page.evaluate(async (dir) => {
    const mod = await import("/tests/workbench-workspace.fixture.ts");
    mod.createNamedWorkspace("harness", dir);
  }, folder);
  const harnessWsRow = tree.getByRole("treeitem", { name: /^harness\b/ });
  await expect(harnessWsRow).toBeVisible();
  const harnessWsId = (await harnessWsRow.getAttribute("data-id"))!.slice("workspace:".length);
  const harnessNewSessionRow = tree.locator(`[data-id="new-session:${harnessWsId}"]`);
  await expect(harnessNewSessionRow).toBeVisible();

  // Create a child session (sidechat) under Hello.
  await composer.fill("/side");
  await composer.press("Enter");
  const sidePanel = page.locator(".dv-active-group .chat-panel[data-chat-tab-id]");
  const sideTabId = await sidePanel.getAttribute("data-chat-tab-id");
  expect(sideTabId).toBeTruthy();
  const sideSessionId = await page.evaluate(
    async (tabId) => (await import("/tests/sidechat.fixture.ts")).sessionForTab(tabId),
    sideTabId!,
  );
  const childRow = tree.locator(`.vc-tree-row[data-id="${sideSessionId}"]`);
  await expect(parentRow).toHaveAttribute("aria-expanded", "true");
  await expect(childRow).toBeVisible();

  // Collapse Hello, then click New session under harness.
  await parentRow.locator(".vc-tree-twistie").click();
  await expect(parentRow).toHaveAttribute("aria-expanded", "false");
  await expect(childRow).toHaveCount(0);

  await harnessNewSessionRow.click();
  await expect(harnessNewSessionRow).toHaveAttribute("aria-selected", "true");
  await expect(
    page
      .getByRole("tabpanel", { name: "New conversation", exact: true })
      .getByRole("textbox", { name: "Message Harness", exact: true }),
  ).toBeFocused();
  await expect(parentRow).toHaveAttribute("aria-expanded", "false");
  await expect(childRow).toHaveCount(0);

  // Reload (cold load) and click New session under harness; pre-existing parent stays collapsed.
  await page.reload();
  await waitForWorkbench(page);
  await expect(page.getByRole("contentinfo", { name: "Status Bar", exact: true })).toContainText(
    "Connected",
  );
  const tree2 = page.getByRole("tree", { name: "Sessions", exact: true });
  const parentRow2 = tree2.locator(`.vc-tree-row[data-id="${parentId}"]`);
  const childRow2 = tree2.locator(`.vc-tree-row[data-id="${sideSessionId}"]`);
  const harnessNewSessionRow2 = tree2.locator(`[data-id="new-session:${harnessWsId}"]`);
  await expect(parentRow2).toBeVisible();
  await expect(parentRow2).toHaveAttribute("aria-expanded", "false");
  await expect(childRow2).toHaveCount(0);

  await harnessNewSessionRow2.click();
  await expect(harnessNewSessionRow2).toHaveAttribute("aria-selected", "true");
  await expect(
    page
      .getByRole("tabpanel", { name: "New conversation", exact: true })
      .getByRole("textbox", { name: "Message Harness", exact: true }),
  ).toBeFocused();
  await expect(parentRow2).toHaveAttribute("aria-expanded", "false");
  await expect(childRow2).toHaveCount(0);
});

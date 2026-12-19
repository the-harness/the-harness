import { expect, test } from "./fixtures.ts";

test("pinned conversations reopen by keyboard and leave the last navigator row reachable", async ({ page }, testInfo) => {
  await page.goto("/tests/session-pinning.fixture.html");
  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  const row = tree.getByRole("treeitem", { name: /^Conversation 1,/ });
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Pin conversation", exact: true }).click();
  const pinned = page.getByRole("list", { name: "Pinned conversations" });
  const title = pinned.getByRole("button", { name: "Conversation 1", exact: true });
  await expect(title).toBeVisible();
  await title.focus();
  await title.press("Enter");
  await expect(title).toHaveAttribute("aria-current", "true");
  await expect(page.getByRole("textbox", { name: "Message Harness" })).toBeFocused();

  await tree.focus();
  await tree.press("End");
  const last = tree.locator(".vc-tree-row.focused");
  await expect(last).toContainText("Conversation 30");
  await expect(last).toBeInViewport({ ratio: 0.97 });
  const bounds = await page.locator(".navigator-viewport").boundingBox();
  const lastBounds = await last.boundingBox();
  expect(lastBounds!.y + lastBounds!.height).toBeLessThanOrEqual(bounds!.y + bounds!.height + 1);
  await page.screenshot({ path: testInfo.outputPath("pinned-navigation.png") });

  await title.focus();
  await title.press("Shift+F10");
  await page.getByRole("menuitem", { name: "Unpin conversation", exact: true }).click();
  await expect(pinned).toHaveCount(0);
});

test("workspace rename menu opens the workspace name editor", async ({ page }) => {
  await page.goto("/tests/session-pinning.fixture.html");
  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  const row = tree.locator('[data-id="workspace:project"]');
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename workspace", exact: true }).click();
  const input = tree.getByRole("textbox", { name: "Workspace name", exact: true });
  await expect(input).toBeFocused();
  await input.fill("Renamed workspace");
  await input.press("Enter");
  await expect(row).toContainText("Renamed workspace");
});

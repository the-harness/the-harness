import { expect, test, waitForWorkbench } from "./fixtures.ts";

test("hides Extensions panel and command in share viewer sessions", async ({ browser, page }) => {
  await page.goto("/");
  await waitForWorkbench(page);

  await expect(page.getByRole("button", { name: "Extensions", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "New Conversation" }).first().click();
  const composer = page.getByRole("textbox", { name: "Message Harness" });
  await composer.click();
  await page.keyboard.type("hello");
  await page.keyboard.press("Enter");

  const sessionNode = page
    .getByRole("tree", { name: "Sessions", exact: true })
    .locator('[role="treeitem"][aria-level="2"]:not([data-id^="new-session:"])')
    .first();
  await expect(sessionNode).toBeVisible();
  await sessionNode.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Share conversation…" }).click();

  const dialog = page.getByRole("dialog", { name: "Share Conversation", exact: true });
  await expect(dialog).toBeVisible();
  const urlInput = dialog.locator(".host-share-input");
  await expect(urlInput).toHaveValue(/\/s\/[A-Za-z0-9]{16}#/);
  const shareUrl = await urlInput.inputValue();

  const shareContext = await browser.newContext();
  const errors: Error[] = [];
  const sharePage = await shareContext.newPage();
  sharePage.on("pageerror", (error) => errors.push(error));
  try {
    await sharePage.goto(shareUrl);
    await waitForWorkbench(sharePage);

    await expect(sharePage.getByRole("button", { name: "Extensions", exact: true })).toHaveCount(0);

    await sharePage.getByRole("button", { name: "Open command palette" }).click();
    await sharePage.keyboard.type("Show Extensions");
    await expect(sharePage.getByRole("option", { name: /Show Extensions/i })).toHaveCount(0);

    expect(errors).toEqual([]);
  } finally {
    await shareContext.close();
  }
});

import { expect, test } from "./fixtures.ts";
import { openSide, screenshot, withConversation } from "./sidechat-next.helpers.ts";

test("deleting a middle side conversation closes its descendant tabs", async ({ page }) => {
  await withConversation(page, async (_main, input) => {
    const parent = await openSide(page, input);
    const nested = await openSide(page, parent.composer);
    const tree = page.getByRole("tree", { name: "Conversations", exact: true });
    page.on("dialog", (dialog) => void dialog.accept());
    await tree.locator(`[data-id="${parent.sessionId}"]`).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete conversation…", exact: true }).click();
    await expect(tree.locator(`[data-id="${nested.sessionId}"]`)).toHaveCount(0);
    await screenshot(page, "delete-subtree-tabs");
    await expect(page.locator(".chat-panel[data-chat-tab-id]")).toHaveCount(0);
    await expect(page.getByRole("tab", { name: "Side chat", exact: true })).toHaveCount(0);
  });
});

test("returning from an ordinary fork does not create a side chat tab", async ({ page }) => {
  await withConversation(page, async (main, _input, rootId) => {
    await main.getByRole("button", { name: "Fork Session After This Turn", exact: true }).click();
    await expect(main.getByRole("heading")).toContainText("(Fork)");
    const tree = page.getByRole("tree", { name: "Conversations", exact: true });
    await tree.locator(`[data-id="${rootId}"]`).click();
    await expect(tree.locator(`[data-id="${rootId}"]`)).toHaveAttribute("aria-selected", "true");
    await screenshot(page, "ordinary-fork-return");
    await expect(page.locator(".chat-panel[data-chat-tab-id]")).toHaveCount(0);
  });
});

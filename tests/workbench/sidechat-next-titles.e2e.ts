import { expect, test } from "./fixtures.ts";
import { openSide, screenshot, withConversation } from "./sidechat-next.helpers.ts";

test("split copies of a side chat keep their live conversation titles", async ({ page }) => {
  await withConversation(page, async (_main, input) => {
    const side = await openSide(page, input);
    await side.composer.fill("/title Release discussion");
    await side.composer.press("Enter");
    const tab = page.getByRole("tab", { name: "Release discussion", exact: true });
    await expect(tab).toBeVisible();
    await tab.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Split Right", exact: true }).click();
    await expect(page.locator(".chat-panel[data-chat-tab-id]")).toHaveCount(2);
    await screenshot(page, "split-live-title");
    await expect(tab).toHaveCount(2);
    const copiedInput = page.locator(".dv-active-group .chat-panel[data-chat-tab-id]")
      .getByRole("textbox", { name: "Message Harness", exact: true });
    await copiedInput.fill("/title Updated release discussion");
    await copiedInput.press("Enter");
    await expect(page.getByRole("tab", { name: "Updated release discussion", exact: true })).toHaveCount(2);
  });
});

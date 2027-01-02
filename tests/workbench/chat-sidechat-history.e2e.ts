import { expect, test } from "./fixtures.ts";

test("side chats and nested side chats retain their source history", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("tree", { name: "Conversations", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Open command palette", exact: true }).press("ControlOrMeta+n");
  const main = page.locator(".chat-panel:not([data-chat-tab-id])");
  const mainComposer = main.getByRole("textbox", { name: "Message Harness", exact: true });
  await mainComposer.fill("Keep this source history");
  await mainComposer.press("Enter");
  await expect(main.getByText("Processed:")).toBeVisible();
  await main.getByRole("button", { name: "Stop response", exact: true }).click();
  await expect(main.getByRole("button", { name: "Stop response", exact: true })).toHaveCount(0);

  let composer = mainComposer;
  for (const count of [1, 2]) {
    await composer.fill("/side");
    await composer.press("Enter");
    await expect(page.getByRole("tab", { name: "Side chat", exact: true })).toHaveCount(count);
    const side = page.locator(".dv-active-group .chat-panel[data-chat-tab-id]");
    composer = side.getByRole("textbox", { name: "Message Harness", exact: true });
    await expect(composer).toBeFocused();
    await expect(side.getByRole("region", { name: "Messages", exact: true })
      .getByText("Keep this source history", { exact: true })).toBeVisible();
  }
});

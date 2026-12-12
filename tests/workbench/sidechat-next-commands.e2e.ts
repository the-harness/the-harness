import { expect, test } from "./fixtures.ts";
import { openSide, phase, screenshot, withConversation } from "./sidechat-next.helpers.ts";

test("an unknown side chat model remains editable without changing either session model", async ({ page }) => {
  await withConversation(page, async (main, input) => {
    const side = await openSide(page, input);
    await side.composer.fill("/model missing-side-model");
    await side.composer.press("Enter");
    if (phase === "before") await screenshot(page, "invalid-model-command");
    await expect(page.getByText("Unknown model: missing-side-model", { exact: true })).toBeVisible();
    await expect(page.getByText("Unknown model: missing-side-model", { exact: true })).toBeInViewport();
    await expect(side.composer).toHaveValue("/model missing-side-model");
    await expect(side.panel.getByRole("button", { name: "Select model", exact: true })).toContainText("Side chat next audit");
    await expect(main.getByRole("button", { name: "Select model", exact: true })).toContainText("Side chat next audit");
    if (phase !== "before") await screenshot(page, "invalid-model-command");
    await side.composer.fill("/model audit-other-model");
    await side.composer.press("Enter");
    await expect(side.panel.getByRole("button", { name: "Select model", exact: true })).toContainText("Alternate side model");
    await expect(main.getByRole("button", { name: "Select model", exact: true })).toContainText("Side chat next audit");
  });
});

test("a side chat rename without a title keeps its command available for correction", async ({ page }) => {
  await withConversation(page, async (_main, input) => {
    const side = await openSide(page, input);
    await side.composer.fill("/title   ");
    await side.composer.press("Enter");
    if (phase === "before") await screenshot(page, "missing-title-command");
    await expect(page.getByText("Use /title <title>.", { exact: true })).toBeVisible();
    await expect(page.getByText("Use /title <title>.", { exact: true })).toBeInViewport();
    await expect(side.composer).toHaveValue("/title   ");
    await expect(page.getByRole("tab", { name: "Side chat", exact: true })).toBeVisible();
    if (phase !== "before") await screenshot(page, "missing-title-command");
    await side.composer.fill("/title Corrected side discussion");
    await side.composer.press("Enter");
    await expect(page.getByRole("tab", { name: "Corrected side discussion", exact: true })).toBeVisible();
  });
});

import { expect, test } from "./component-fixtures.ts";

test("a question in a short conversation pane keeps the composer controls reachable", async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 900 });
  await page.goto("/tests/empty.html");
  await page.evaluate(async () => (await import("/tests/responsive-composer.fixture.ts")).mount());
  const pane = page.getByRole("region", { name: "Conversation pane" });
  const input = pane.locator(".composer textarea");
  await expect(input).toBeVisible();
  const controlsContained = await pane.evaluate((container) => {
    const viewport = container.getBoundingClientRect();
    return [container.querySelector(".composer textarea")!, container.querySelector(".composer-toolbar")!].every((control) => {
      const rect = control.getBoundingClientRect();
      return rect.top >= viewport.top && rect.bottom <= viewport.bottom;
    });
  });
  expect(controlsContained).toBe(true);
  const lastChoice = pane.getByText("Option 8", { exact: true });
  await lastChoice.scrollIntoViewIfNeeded();
  await lastChoice.click();
  await expect(pane.getByRole("button", { name: "Submit answer", exact: true })).toBeEnabled();
  await input.fill("Additional context");
  await expect(input).toHaveValue("Additional context");
  await pane.getByRole("button", { name: "Skip", exact: true }).click();
  await expect(page.getByRole("status", { name: "Question resolution" })).toHaveText("cancelled");
});

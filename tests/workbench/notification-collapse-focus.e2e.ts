import { expect, test } from "./fixtures.ts";
import { capture, mount } from "./notification-next.fixture.ts";

test.use({ webServerFromWorkspaceRoot: true });

test("collapsing a notification that now fits preserves keyboard focus", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 480 });
  await mount(page);
  await page.evaluate(async () => (await import("/tests/notification-next.fixture.ts")).show({
    message: "Workspace scan finished with 12 updated files.",
    severity: "info", actions: [], durationMs: 0,
  }));
  await page.getByRole("button", { name: "Expand notification" }).press("Enter");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "Collapse notification" }).press("Enter");
  await expect(page.getByRole("button", { name: "Expand notification" })).toHaveCount(0);
  await capture(page, "toast-collapse-focus");
  await expect(page.locator(".ui-notification-toast")).toBeFocused();
});

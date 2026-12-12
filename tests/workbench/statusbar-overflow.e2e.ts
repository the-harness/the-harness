import { fileURLToPath } from "node:url";
import { expect, test, waitForWorkbench } from "./fixtures.ts";

test("long contributed status labels fit a narrow workbench without hiding connection controls", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await waitForWorkbench(page);
  const text = "$(sync) Synchronizing a very long workspace name with the remote development environment";
  await page.evaluate(async ({ statusBar, text }) => {
    const [{ appScope }, { UiStatusBarService }] = await Promise.all([
      import("/tests/app-scope.ts"), import(statusBar),
    ]);
    const scope = appScope();
    const item = scope.run(() => scope.get(UiStatusBarService).useItem());
    item.text = text;
    item.tooltip = "Synchronization details";
    item.visible = true;
  }, {
    statusBar: `/@fs${fileURLToPath(new URL("../../packages/ui-status-bar/src/index.ts", import.meta.url))}`,
    text,
  });
  const item = page.getByLabel(text.replace("$(sync) ", ""), { exact: true });
  await expect(item).toBeVisible();
  await expect(page.getByRole("button", { name: "Harness connection", exact: true })).toBeInViewport({ ratio: 1 });
  await expect.poll(() => page.locator(".connection-label").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  const footer = page.locator("footer.statusbar");
  await expect.poll(() => footer.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await expect(item).toBeInViewport({ ratio: 1 });
  await item.focus();
  await expect(page.getByRole("tooltip")).toContainText("Synchronization details");
});

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";

async function openRecorder(page: Page) {
  await page.setViewportSize({ width: 320, height: 240 });
  await page.goto("/");
  await waitForWorkbench(page);
  const mod = process.platform === "darwin" ? "Meta" : "Control";
  await page.keyboard.press(`${mod}+k`);
  await page.keyboard.press(`${mod}+s`);
  const search = page.getByRole("searchbox", { name: "Search keybindings" });
  await search.fill("@command:workbench.toggleSidebar");
  await page.getByRole("grid", { name: "Keyboard Shortcuts" }).getByRole("row").filter({ hasText: "workbench.toggleSidebar" }).dblclick();
  return page.getByRole("dialog", { name: /Define keybinding/ });
}

async function capture(page: Page, name: string) {
  const directory = process.env.HARNESS_RESPONSIVE_SCREENSHOTS;
  if (!directory) return;
  mkdirSync(directory, { recursive: true });
  await page.screenshot({ path: join(directory, `${name}.png`), animations: "disabled" });
}

test("long two-step keybindings remain inside a narrow recorder", async ({ page }) => {
  test.setTimeout(90_000);
  const recorder = await openRecorder(page);
  const input = recorder.getByRole("textbox", { name: "Key combination" });
  await input.press("Control+Alt+Shift+Meta+ArrowLeft");
  await input.press("Control+Alt+Shift+Meta+ArrowRight");
  await capture(page, "long-two-step-keybinding");
  const bounds = await recorder.evaluate((dialog) => {
    const outer = dialog.parentElement!.getBoundingClientRect();
    return [...dialog.querySelectorAll(".define-output kbd")].every((key) => {
      const rect = key.getBoundingClientRect();
      return rect.left >= outer.left && rect.right <= outer.right;
    });
  });
  expect(bounds).toBe(true);
  await input.press("Enter");
  await expect(recorder).toBeHidden();
});

test("keybinding recorder stays scrollable when its editor becomes short", async ({ page }) => {
  test.setTimeout(90_000);
  const recorder = await openRecorder(page);
  await page.setViewportSize({ width: 320, height: 180 });
  const input = recorder.getByRole("textbox", { name: "Key combination" });
  await input.press("Control+s");
  await capture(page, "short-keybinding-recorder");
  const contained = await recorder.evaluate((dialog) => {
    const outer = dialog.parentElement!.getBoundingClientRect();
    const rect = dialog.getBoundingClientRect();
    return rect.top >= outer.top && rect.bottom <= outer.bottom;
  });
  expect(contained).toBe(true);
  await input.scrollIntoViewIfNeeded();
  await expect(input).toBeInViewport();
  await input.press("Enter");
  await expect(recorder).toBeHidden();
});

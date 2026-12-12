import { mkdirSync } from "node:fs";
import { expect, test, waitForWorkbench } from "./fixtures.ts";

test("the advertised command center shortcut opens commands without consuming the keybindings chord", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await page.goto("/");
  await waitForWorkbench(page);
  const trigger = page.getByRole("button", { name: "Open command palette", exact: true });
  const shortcut = await trigger.getAttribute("aria-keyshortcuts");
  expect(shortcut).toBeTruthy();
  await trigger.focus();
  await trigger.press(shortcut!.replace(/^f(\d+)$/i, "F$1"));
  const search = page.getByRole("combobox", { name: "Search commands", exact: true });
  try {
    await expect(search).toBeFocused();
  } finally {
    if (process.env.COMMAND_CENTER_EVIDENCE) {
      mkdirSync(process.env.COMMAND_CENTER_EVIDENCE, { recursive: true });
      await page.screenshot({ path: `${process.env.COMMAND_CENTER_EVIDENCE}/command-center-shortcut.png` });
    }
  }
  await expect(search).toHaveValue(">");
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await trigger.press("ControlOrMeta+k");
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByRole("searchbox", { name: "Search keybindings", exact: true })).toBeVisible();
});

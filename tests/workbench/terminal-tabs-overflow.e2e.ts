import { expect, test } from "./component-fixtures.ts";
import { mockTerminalTransport } from "./terminal-transport.ts";

test("terminal tabs keep their row height and scroll to keyboard focus", async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 180 });
  await mockTerminalTransport(page, {
    list: () => Array.from({ length: 12 }, (_, index) => ({
      id: `overflow-terminal-${index}`,
      title: `Shell ${index + 1}`,
      cwd: "/workspace",
      pid: index + 1,
      cols: 80,
      rows: 24,
      exited: false,
      exitCode: null,
    })),
  });
  await page.goto("/tests/mount.html?entry=/tests/ui-terminal-panel.fixture.ts");
  const tabs = page.locator("aside");
  const rows = tabs.getByRole("group");
  await expect(rows).toHaveCount(12);
  await expect.poll(() => rows.first().evaluate((row) => row.getBoundingClientRect().height)).toBe(24);
  await expect.poll(() => tabs.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeGreaterThan(100);
  const last = page.getByRole("button", { name: "Shell 12", exact: true });
  await last.focus();
  await expect.poll(() => tabs.evaluate((element) => element.scrollTop)).toBeGreaterThan(100);
  await last.press("Enter");
  await expect(last).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".xterm-helper-textarea:visible")).toBeFocused();
});

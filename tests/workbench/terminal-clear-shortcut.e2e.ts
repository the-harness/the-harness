import { expect, test } from "./fixtures.ts";
import { openWorkbenchTerminals } from "./terminal-transport.ts";

test("clearing a focused terminal keeps the command palette closed", async ({ page, request, server }) => {
  const title = `Terminal shortcut ${crypto.randomUUID()}`;
  const terminals = await openWorkbenchTerminals(server, request);
  const { id } = await terminals.create({ title, shell: "/bin/sh", args: ["-s"] });

  try {
    await page.goto("/");
    await page.getByRole("button", { name: "Toggle bottom panel" }).click();
    await page.getByRole("button", { name: title }).click();

    expect(await terminals.write(
      id,
      "i=0; while [ \"$i\" -lt 120 ]; do echo 'Terminal output'; i=$((i+1)); done\n",
    )).toBe(true);
    const screen = page.locator(".xterm:visible");
    const viewport = screen.locator(".xterm-viewport");
    const scrollback = () =>
      viewport.evaluate((element) => element.scrollHeight - element.clientHeight);
    await expect.poll(scrollback).toBeGreaterThan(100);

    const input = screen.locator(".xterm-helper-textarea");
    await input.focus();
    await expect(input).toBeFocused();
    await page.keyboard.press("ControlOrMeta+k");
    await expect.poll(scrollback).toBe(0);

    const palette = page.getByRole("combobox", { name: "Search commands", exact: true });
    await expect(palette).toHaveCount(0);
    await expect(input).toBeFocused();

    await page.getByRole("button", { name: "Open command palette", exact: true }).focus();
    await page.keyboard.press("ControlOrMeta+k");
    await expect(palette).toBeVisible();
  } finally {
    try {
      await terminals.kill(id);
    } finally {
      terminals.close();
    }
  }
});

import { expect, test, waitForWorkbench } from "./fixtures.ts";

const mod = process.platform === "darwin" ? "Meta" : "Control";

test("Settings opens only as a modal dialog from all entry points and closes cleanly", async ({
  page,
}) => {
  await page.goto("/");
  await waitForWorkbench(page);

  const settingsDialog = page.getByRole("dialog", { name: "Settings", exact: true });
  const settingsTab = page.getByRole("tab", { name: "Settings", exact: true });

  // 1. Open from Manage gear menu
  const manageBtn = page.getByRole("button", { name: "Manage", exact: true });
  await manageBtn.click();
  await page.getByRole("menuitem", { name: /Settings/ }).click();
  await expect(settingsDialog).toBeVisible();
  await expect(settingsDialog).toHaveAttribute("aria-modal", "true");
  await expect(settingsDialog.getByRole("button", { name: "Open Settings in Editor" })).toHaveCount(0);
  await expect(settingsTab).toHaveCount(0);

  // Close with Escape
  await page.keyboard.press("Escape");
  await expect(settingsDialog).toBeHidden();
  await expect(settingsTab).toHaveCount(0);

  // 2. Open with Cmd+, / Ctrl+,
  await page.keyboard.press(`${mod}+,`);
  await expect(settingsDialog).toBeVisible();
  await expect(settingsDialog.getByRole("searchbox", { name: "Search settings" })).toBeFocused();
  await expect(settingsTab).toHaveCount(0);

  // Close with close button
  await settingsDialog.getByRole("button", { name: "Close Settings", exact: true }).click();
  await expect(settingsDialog).toBeHidden();

  // 3. Open from Command Palette
  await page.keyboard.press("F1");
  const paletteInput = page.getByRole("combobox", { name: "Search commands", exact: true });
  await paletteInput.fill(">Open Settings");
  await page.getByRole("option", { name: /Open Settings/ }).first().click();
  await expect(settingsDialog).toBeVisible();
  await expect(settingsTab).toHaveCount(0);

  // Close by clicking backdrop
  await page.mouse.click(8, 8);
  await expect(settingsDialog).toBeHidden();

  // 4. Open Model Providers from Welcome card
  const modelProvidersBtn = page.getByRole("button", { name: /Model providers/i });
  if (await modelProvidersBtn.isVisible()) {
    await modelProvidersBtn.click();
    await expect(settingsDialog).toBeVisible();
    await expect(
      settingsDialog.getByRole("button", { name: "Model Providers", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(settingsTab).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(settingsDialog).toBeHidden();
  }
});

test("Keyboard Shortcuts opens only as a modal dialog from all entry points and closes cleanly", async ({
  page,
}) => {
  await page.goto("/");
  await waitForWorkbench(page);

  const keybindingsDialog = page.getByRole("dialog", { name: "Keyboard Shortcuts", exact: true });
  const keybindingsTab = page.getByRole("tab", { name: "Keyboard Shortcuts", exact: true });

  // 1. Open from Manage gear menu
  await page.getByRole("button", { name: "Manage", exact: true }).click();
  await page.getByRole("menuitem", { name: /Keyboard Shortcuts/ }).click();
  await expect(keybindingsDialog).toBeVisible();
  await expect(keybindingsDialog).toHaveAttribute("aria-modal", "true");
  await expect(keybindingsDialog.getByRole("grid", { name: "Keyboard Shortcuts" })).toBeVisible();
  await expect(keybindingsDialog.getByRole("searchbox", { name: "Search keybindings" })).toBeFocused();
  await expect(keybindingsTab).toHaveCount(0);

  // Close with Escape
  await page.keyboard.press("Escape");
  await expect(keybindingsDialog).toBeHidden();
  await expect(keybindingsTab).toHaveCount(0);

  // 2. Open with Cmd+K Cmd+S chord
  await page.keyboard.press(`${mod}+k`);
  await page.keyboard.press(`${mod}+s`);
  await expect(keybindingsDialog).toBeVisible();
  await expect(keybindingsDialog.getByRole("searchbox", { name: "Search keybindings" })).toBeFocused();
  await expect(keybindingsTab).toHaveCount(0);

  // Close with close button
  await keybindingsDialog.getByRole("button", { name: "Close Keyboard Shortcuts", exact: true }).click();
  await expect(keybindingsDialog).toBeHidden();

  // 3. Open from Command Palette
  await page.keyboard.press("F1");
  const paletteInput = page.getByRole("combobox", { name: "Search commands", exact: true });
  await paletteInput.fill(">Open Keyboard Shortcuts");
  await page.getByRole("option", { name: /Preferences: Open Keyboard Shortcuts/ }).click();
  await expect(keybindingsDialog).toBeVisible();
  await expect(keybindingsTab).toHaveCount(0);

  // Close by clicking backdrop
  await page.mouse.click(8, 8);
  await expect(keybindingsDialog).toBeHidden();
});

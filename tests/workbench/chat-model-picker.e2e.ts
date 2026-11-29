import { expect, test, type Page } from "@playwright/test";

const models = [
  { id: "model-a", name: "Model Alpha", provider: "fixture", reasoning: ["off", "low", "high", "max"], defaultReasoning: "high" },
  { id: "model-b", name: "Model Beta", provider: "fixture", reasoning: true, defaultReasoning: true },
];

async function openChat(page: Page) {
  const patches = new Set<string>();
  const starts: Array<{ modelId: string; reasoning: boolean | string | null }> = [];
  await page.routeWebSocket((url) => url.pathname === "/api/transport/ws", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((raw) => {
      const frame = JSON.parse(raw.toString());
      if (frame.type === "request" && frame.path.includes("state-sync")) patches.add(frame.id);
      if (frame.type === "request" && frame.path === "/rpc/chat.listModels") {
        socket.send(JSON.stringify({ type: "response", id: frame.id, ok: true, result: models }));
      } else if (frame.type === "request" && frame.path === "/rpc/chat.start") {
        starts.push(frame.body);
        socket.send(JSON.stringify({ type: "response", id: frame.id, ok: true }));
      } else {
        server.send(raw);
      }
    });
    server.onMessage((raw) => {
      const frame = JSON.parse(raw.toString());
      if (frame.type === "response") patches.delete(frame.id);
      socket.send(raw);
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Open command palette", exact: true }).press("ControlOrMeta+n");
  await expect(page.getByRole("textbox", { name: "Message Harness" })).toBeVisible();
  return { starts, settled: () => expect.poll(() => patches.size).toBe(0) };
}

test("model picker displays and sends the active conversation's model after switching conversations", async ({ page }) => {
  const { starts, settled } = await openChat(page);
  const picker = page.getByRole("button", { name: "Select model", exact: true });
  const input = page.getByRole("textbox", { name: "Message Harness" });
  const title = `Alpha picker ${crypto.randomUUID()}`;
  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  await tree.getByRole("treeitem", { name: /^New conversation\b/, selected: true }).click();
  await tree.press("F2");
  const rename = tree.getByRole("textbox", { name: "Conversation title", exact: true });
  await rename.fill(title);
  await rename.press("Enter");
  await expect(picker).toContainText("Model Alpha");
  await picker.click();
  await page.getByRole("radio", { name: "High", exact: true }).click();
  await page.keyboard.press("Escape");
  await input.fill("Draft kept in Alpha");
  await page.getByRole("button", { name: "Open command palette", exact: true }).press("ControlOrMeta+n");
  await expect(input).toHaveValue("");
  await picker.click();
  await page.getByRole("option", { name: "Model Beta", exact: true }).click();
  await picker.click();
  await page.getByRole("radio", { name: "Off", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(picker).toHaveText(/Model Beta\s*·\s*Off/);

  await tree.getByRole("treeitem", { name: new RegExp(`^${title}`) }).click();
  await expect(input).toHaveValue("Draft kept in Alpha");
  await expect(picker).toHaveText(/Model Alpha\s*·\s*High/);
  await settled();
  await page.reload();
  await expect(picker).toHaveText(/Model Alpha\s*·\s*High/);
  await expect(input).toHaveValue("Draft kept in Alpha");
  await input.press("Enter");
  await expect.poll(() => starts.at(-1)).toMatchObject({ modelId: "model-a", reasoning: "high" });
});

test("model picker dismisses on conversation changes without taking focus from the new composer", async ({ page }) => {
  await openChat(page);
  const picker = page.getByRole("button", { name: "Select model", exact: true });
  await picker.press("Enter");
  await expect(page.getByRole("listbox", { name: "Models" })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+n");
  await expect(page.getByRole("listbox", { name: "Models" })).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Message Harness" })).toBeFocused();
  await expect(picker).toHaveAttribute("aria-expanded", "false");
});

test("thinking shows the provider's effective default and preserves Off after reload", async ({ page }) => {
  const { starts, settled } = await openChat(page);
  const picker = page.getByRole("button", { name: "Select model", exact: true });
  await expect(picker).toHaveText(/Model Alpha\s*·\s*High/);
  await picker.click();
  const popup = page.getByRole("dialog", { name: "Select model", exact: true });
  await expect(popup.getByRole("radio")).toHaveText(["Off", "Low", "High", "Max"]);
  await expect(popup.getByRole("radio", { name: "High", exact: true })).toHaveAttribute("aria-checked", "true");
  await popup.getByRole("radio", { name: "Off", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(picker).toHaveText(/Model Alpha\s*·\s*Off/);
  await settled();
  await page.reload();
  await expect(picker).toHaveText(/Model Alpha\s*·\s*Off/);
  await picker.click();
  await expect(popup.getByRole("radio", { name: "Off", exact: true })).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  const input = page.getByRole("textbox", { name: "Message Harness", exact: true });
  await input.fill("Use non-thinking mode");
  await input.press("Enter");
  await expect.poll(() => starts.at(-1)).toMatchObject({ modelId: "model-a", reasoning: "off" });
});

for (const width of [1440, 320]) {
  test(`model trigger keeps balanced spacing after the first message at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    await page.getByRole("button", { name: "Open command palette", exact: true }).press("ControlOrMeta+n");
    const input = page.getByRole("textbox", { name: "Message Harness", exact: true });
    await input.fill("Check model picker spacing");
    await input.press("Enter");
    const preset = page.getByRole("button", { name: "Agent preset: Pi Coding Agent", exact: true });
    await expect(preset).toBeVisible();
    const picker = page.getByRole("button", { name: "Select model", exact: true });
    const separator = page.locator(".composer-preset-separator");
    const inputBounds = await input.boundingBox();
    await page.mouse.move(inputBounds!.x + 10, inputBounds!.y + 10);
    await expect(separator).toHaveCSS("opacity", "0.55");
    const bounds = await picker.boundingBox();
    await picker.hover();
    await expect(separator).toHaveCSS("opacity", "0");
    expect(await picker.boundingBox()).toEqual(bounds);
    const hoverBackground = await picker.evaluate((button) => getComputedStyle(button).backgroundColor);
    const spacing = await picker.evaluate((button) => {
      const bounds = button.getBoundingClientRect();
      const name = button.querySelector(".model-picker-name")!.getBoundingClientRect();
      const chevron = button.querySelector(".model-picker-chevron")!.getBoundingClientRect();
      const separator = button.previousElementSibling!.getBoundingClientRect();
      const preset = button.previousElementSibling!.previousElementSibling!;
      const icon = preset.querySelector(".composer-preset-glyph")!.getBoundingClientRect();
      const presetBounds = preset.getBoundingClientRect();
      const presetStyle = getComputedStyle(preset);
      const modelStyle = getComputedStyle(button);
      return {
        leftInset: name.left - bounds.left,
        rightInset: bounds.right - chevron.right,
        beforeSeparator: separator.left - icon.right,
        afterSeparator: name.left - separator.right,
        presetPadding: [presetStyle.paddingTop, presetStyle.paddingRight, presetStyle.paddingBottom, presetStyle.paddingLeft],
        modelPadding: [modelStyle.paddingTop, modelStyle.paddingRight, modelStyle.paddingBottom, modelStyle.paddingLeft],
        heightDifference: Math.abs(presetBounds.height - bounds.height),
        topDifference: Math.abs(presetBounds.top - bounds.top),
        iconSize: icon.width,
      };
    });
    expect(spacing.leftInset).toBeGreaterThanOrEqual(7);
    expect(spacing.leftInset).toBeCloseTo(spacing.rightInset, 0);
    expect(spacing.beforeSeparator).toBeCloseTo(spacing.afterSeparator, 0);
    expect(spacing.beforeSeparator).toBeGreaterThanOrEqual(4);
    expect(spacing.beforeSeparator).toBeLessThan(8);
    expect(spacing.presetPadding).toEqual(spacing.modelPadding);
    expect(spacing.heightDifference).toBeLessThan(1);
    expect(spacing.topDifference).toBeLessThan(1);
    expect(spacing.iconSize).toBeLessThan(12);
    await preset.hover();
    await expect(preset).toHaveCSS("background-color", hoverBackground);
    await expect(separator).toHaveCSS("opacity", "0");
    const presetPopup = page.getByRole("dialog", { name: "Agent preset: Pi Coding Agent", exact: true });
    await expect(preset).toHaveAttribute("aria-expanded", "false");
    await expect(presetPopup).toHaveCount(0);
    expect(await picker.boundingBox()).toEqual(bounds);
    await page.mouse.move(inputBounds!.x + 10, inputBounds!.y + 10);
    await expect(separator).toHaveCSS("opacity", "0.55");
    expect(await picker.boundingBox()).toEqual(bounds);
    await preset.click();
    await expect(presetPopup).toContainText("Pi Coding Agent");
    await expect(preset).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(presetPopup).toHaveCount(0);
    await expect(preset).toBeFocused();
    await preset.press("Enter");
    await expect(presetPopup).toBeVisible();
    await page.getByRole("heading", { name: "Check model picker spacing", exact: true }).click();
    await expect(presetPopup).toHaveCount(0);
    await page.getByRole("button", { name: "Stop response", exact: true }).click();
    await preset.click();
    await expect(presetPopup).toBeVisible();
    await page.keyboard.press("ControlOrMeta+n");
    await expect(presetPopup).toHaveCount(0);
    await expect(input).toBeFocused();
  });

  test(`thinking changes keep the popover bounds stable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await openChat(page);
    await page.getByRole("button", { name: "Select model", exact: true }).click();
    const popup = page.getByRole("dialog", { name: "Select model", exact: true });
    await expect(popup).toBeVisible();
    const bounds = await popup.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(8);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width - 8);
    for (const name of ["Off", "Low", "High", "Max"]) {
      const level = popup.getByRole("radio", { name, exact: true });
      await level.click();
      await expect(level).toHaveAttribute("aria-checked", "true");
      await expect.poll(() => popup.boundingBox()).toEqual(bounds);
    }
  });
}

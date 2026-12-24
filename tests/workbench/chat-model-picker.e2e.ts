import { parseJsonFrame, stringifyJsonFrame } from "../helpers/transport-frames.ts";
import type { ChatModel } from "../../packages/model-selection/src/types.ts";
import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";

const models = [
  { id: "model-a", name: "Model Alpha", provider: "fixture", reasoning: ["off", "low", "high", "max"], defaultReasoning: "high" },
  { id: "model-b", name: "Model Beta", provider: "fixture", reasoning: true, defaultReasoning: true },
];

async function openChat(page: Page, availableModels: readonly ChatModel[] = models, persisted = false) {
  let interceptStarts = !persisted;
  const pendingRequests = new Set<string>();
  const starts: Array<{ modelId: string; reasoning: boolean | string | null }> = [];
  let lastConfigured: { modelId?: string; reasoning?: boolean | string | null } = {};
  await page.routeWebSocket((url) => url.pathname === "/api/transport/ws", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((raw) => {
      const frame = parseJsonFrame(raw);
      if (frame.type === "stream:open" && frame.path.endsWith("/stream/state-sync:modelSelection.models")) {
        socket.send(JSON.stringify({
          type: "stream:data",
          id: frame.id,
          data: JSON.stringify({ type: "snapshot", snapshot: { value: availableModels } }),
        }));
      } else if (frame.type === "request" && frame.path.endsWith("/rpc/modelSelection.configure")) {
        lastConfigured = { ...lastConfigured, ...frame.body };
        pendingRequests.add(frame.id);
        server.send(raw);
      } else if (interceptStarts && frame.type === "request" && frame.path.endsWith("/rpc/sessions.undraft")) {
        starts.push({ ...lastConfigured, ...frame.body } as { modelId: string; reasoning: boolean | string | null });
        socket.send(stringifyJsonFrame({ type: "response", id: frame.id, ok: true }));
      } else {
        if (frame.type === "request") pendingRequests.add(frame.id);
        server.send(raw);
      }
    });
    server.onMessage((raw) => {
      const frame = parseJsonFrame(raw);
      if (frame.type === "response") pendingRequests.delete(frame.id);
      socket.send(raw);
    });
  });
  await page.goto("/");
  await waitForWorkbench(page);
  if (persisted) {
    const id = await page.evaluate(async () => {
      const fixture = await import("/tests/workbench-workspace.fixture.ts");
      fixture.launchSession({ prompt: "" });
      return fixture.persistActiveSession();
    });
    await page.getByRole("tree", { name: "Conversations" }).locator(`[data-id="${id}"]`).click();
    interceptStarts = true;
  } else {
    await page.getByRole("button", { name: "Open command palette", exact: true }).press("ControlOrMeta+n");
  }
  await expect(page.getByRole("textbox", { name: "Message Harness" })).toBeVisible();
  await expect.poll(() => pendingRequests.size).toBe(0);
  return { starts, settled: () => expect.poll(() => pendingRequests.size).toBe(0) };
}

test("model picker displays and sends the active conversation's model after switching conversations", async ({ page }) => {
  const { starts, settled } = await openChat(page, models, true);
  const picker = page.getByRole("button", { name: "Select model", exact: true });
  const input = page.getByRole("textbox", { name: "Message Harness" });
  const title = `Alpha picker ${crypto.randomUUID()}`;
  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  await input.fill("Draft kept in Alpha");
  await tree.getByRole("treeitem", { selected: true }).click();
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
  await page.getByRole("treeitem", { name: "Model Beta", exact: true }).click();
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
  await openChat(page, models, true);
  const picker = page.getByRole("button", { name: "Select model", exact: true });
  await picker.press("Enter");
  await page.getByRole("searchbox", { name: "Search models" }).press("ArrowDown");
  await expect(page.getByRole("treeitem", { name: "Model Alpha", exact: true })).toBeFocused();
  await page.keyboard.press("ControlOrMeta+n");
  await expect(page.getByRole("tree", { name: "Models" })).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Message Harness" })).toBeFocused();
  await expect(picker).toHaveAttribute("aria-expanded", "false");
});

test("thinking shows the provider's effective default and preserves Off after reload", async ({ page }) => {
  const { starts, settled } = await openChat(page, models, true);
  const picker = page.getByRole("button", { name: "Select model", exact: true });
  await expect(picker).toHaveText(/Model Alpha\s*·\s*High/);
  await picker.click();
  const popup = page.getByRole("dialog", { name: "Select model", exact: true });
  await expect(popup.getByRole("radio")).toHaveText(["Off", "Low", "High", "Max"]);
  await expect(popup.getByRole("radio", { name: "High", exact: true })).toHaveAttribute("aria-checked", "true");
  await popup.getByRole("radio", { name: "Off", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(picker).toHaveText(/Model Alpha\s*·\s*Off/);
  await page.getByRole("textbox", { name: "Message Harness", exact: true }).fill("Use non-thinking mode");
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

test("switching provider tabs keeps the picker and its search actions in place", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openChat(page, [models[0]!, { ...models[1]!, provider: "second-provider" }]);
  const picker = page.getByRole("button", { name: "Select model", exact: true });
  await picker.click();
  const popup = page.getByRole("dialog", { name: "Select model", exact: true });
  const search = popup.getByRole("searchbox", { name: "Search models" });
  const settings = popup.getByRole("button", { name: "Manage Model Providers" });
  const selected = popup.getByRole("treeitem", { name: "Model Alpha", exact: true });
  await selected.click();
  await picker.click();
  await expect(selected).toHaveAttribute("aria-selected", "true");
  const colors = await popup.evaluate((el) => {
    const sample = document.createElement("span");
    sample.style.transition = "none";
    el.append(sample);
    const resolve = (token: string) => {
      sample.style.color = `var(${token})`;
      return getComputedStyle(sample).color;
    };
    const selected = resolve("--selected");
    const activeSelection = resolve("--active-selection");
    const focusBorder = resolve("--selection-border");
    sample.remove();
    return {
      selected,
      activeSelection,
      focusBorder,
    };
  });
  await expect(selected).toHaveCSS("background-color", colors.selected);
  await search.press("ArrowDown");
  await expect(selected).toBeFocused();
  await expect(selected).toHaveCSS("background-color", colors.activeSelection);
  await expect(selected).toHaveCSS("outline-color", colors.focusBorder);
  const bounds = await popup.boundingBox();
  const searchBounds = await search.boundingBox();
  const settingsBounds = await settings.boundingBox();
  expect(searchBounds).not.toBeNull();
  expect(settingsBounds!.x).toBeGreaterThan(searchBounds!.x + searchBounds!.width);
  await expect(popup.locator(".model-picker-search .i-codicon-search")).toBeVisible();

  for (const name of ["second-provider", "Starred", "fixture", "All"]) {
    await popup.getByRole("tab", { name, exact: true }).click();
    await expect.poll(() => popup.boundingBox()).toEqual(bounds);
    expect(await search.boundingBox()).toEqual(searchBounds);
  }

  await settings.click();
  await expect(page.getByRole("region", { name: "Model providers", exact: true })).toBeVisible();
});

test("model details and star stay visible beside long names in a narrow picker", async ({ page, browser }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const model = {
    id: `long-model-${crypto.randomUUID()}`,
    name: "Very long model display name with several capabilities and a large context window",
    provider: "fixture",
    contextWindow: 128_000,
    maxTokens: 4096,
    capabilities: [
      { id: "reasoning", label: "Reasoning" },
      { id: "tools", label: "Tool calling" },
      { id: "image", label: "Image input", icon: "i-codicon-device-camera" },
      { id: "pdf", label: "PDF input", icon: "i-codicon-file-pdf" },
      { id: "audio", label: "Audio input", icon: "i-codicon-unmute" },
      { id: "video", label: "Video input", icon: "i-codicon-device-camera-video" },
      { id: "fixture:llm:capability:ocr", label: "OCR", icon: { src: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" } },
    ],
  } satisfies ChatModel;
  await openChat(page, [model]);
  await page.getByRole("button", { name: "Select model", exact: true }).click();

  const popup = page.getByRole("dialog", { name: "Select model", exact: true });
  const row = popup.getByRole("treeitem", { name: model.name, exact: true });
  await expect(row.getByText("128K", { exact: true })).toBeVisible();
  await expect(row).toHaveAttribute("aria-description", /Tool calling.*Video input.*OCR/);
  await expect(row.locator('img[title="OCR"]')).toBeVisible();
  const list = popup.locator(".model-picker-list");
  await expect.poll(() => list.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  const star = row.getByRole("button", { name: `Star ${model.name}`, exact: true });
  await popup.getByRole("searchbox").press("ArrowDown");
  await row.press("Tab");
  await expect(star).toBeFocused();
  await star.press("Enter");
  await expect(star).toHaveAttribute("aria-pressed", "true");
  await expect(popup).toBeVisible();
  await popup.getByRole("tab", { name: "Starred", exact: true }).click();
  await expect(row).toBeVisible();
  const second = await browser.newContext({ baseURL: page.url(), storageState: { cookies: (await page.context().storageState()).cookies, origins: [] } });
  try {
    const otherPage = await second.newPage();
    await openChat(otherPage, [model]);
    await otherPage.getByRole("button", { name: "Select model", exact: true }).click();
    const otherPicker = otherPage.getByRole("dialog", { name: "Select model", exact: true });
    await otherPicker.getByRole("tab", { name: "Starred", exact: true }).click();
    const otherRow = otherPicker.getByRole("treeitem", { name: model.name, exact: true });
    await expect(otherRow).toBeVisible();

    await star.click();
    await expect(row).toHaveCount(0);
    await expect(popup.getByRole("searchbox")).toBeFocused();
    await expect(otherRow).toHaveCount(0);
  } finally {
    await second.close();
  }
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

test("first turn animates preset icon and model selector when locking draft preset", async ({ page }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  await page.getByRole("button", { name: "Open command palette", exact: true }).press("ControlOrMeta+n");
  await expect(page.locator(".preset-selector")).toBeVisible();
  await page.evaluate(() => {
    const observed = { glyph: false, separator: false, moving: false };
    (window as unknown as Record<string, unknown>).__presetAnim = observed;
    new MutationObserver(() => {
      if (document.querySelector(".composer.is-preset-moving")) observed.moving = true;
      if (document.querySelector(".composer-preset-glyph")?.getAnimations().length) observed.glyph = true;
      if (document.querySelector(".composer-preset-separator")?.getAnimations().length) observed.separator = true;
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
  });
  const input = page.getByRole("textbox", { name: "Message Harness", exact: true });
  await input.fill("Check preset lock animation");
  await input.press("Enter");
  await expect(page.locator(".composer-preset-glyph")).toBeVisible();
  await expect(page.locator(".composer.is-preset-moving")).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).__presetAnim)).toEqual({
    glyph: true,
    separator: true,
    moving: true,
  });
});

test("model search preserves modified arrow text selection", async ({ page }) => {
  await page.routeWebSocket((url) => url.pathname === "/api/transport/ws", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((raw) => {
      const frame = parseJsonFrame(raw);
      if (frame.type === "stream:open" && frame.path.endsWith("/stream/state-sync:modelSelection.models")) {
        socket.send(JSON.stringify({
          type: "stream:data",
          id: frame.id,
          data: JSON.stringify({ type: "snapshot", snapshot: { value: models } }),
        }));
      } else server.send(raw);
    });
    server.onMessage((raw) => socket.send(raw));
  });
  await page.goto("/");
  await waitForWorkbench(page);
  await page.getByRole("button", { name: "Open command palette", exact: true }).press("ControlOrMeta+n");
  await page.getByRole("button", { name: "Select model", exact: true }).click();
  const search = page.getByRole("searchbox", { name: "Search models", exact: true });
  await search.fill("Model");
  await search.press("Home");
  await search.press("Shift+ArrowDown");
  if (process.env.COMPOSER_EVIDENCE) {
    const { mkdirSync } = await import("node:fs");
    mkdirSync(process.env.COMPOSER_EVIDENCE, { recursive: true });
    await page.screenshot({ path: `${process.env.COMPOSER_EVIDENCE}/model-search-selection.png` });
  }
  await expect(search).toBeFocused();
  expect(await search.evaluate((element: HTMLInputElement) => element.selectionStart! < element.selectionEnd!)).toBe(true);
});

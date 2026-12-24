import { mkdir } from "node:fs/promises";
import { expect, test, waitForWorkbench } from "./fixtures.ts";

for (const width of [1440, 390]) {
test(`conversation search keeps IME keys and exposes keyboard result actions at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  await page.emulateMedia({ colorScheme: width === 390 ? "light" : "dark" });
  await page.goto("/");
  await waitForWorkbench(page);
  await page.evaluate(async () => (await import("/tests/session-search-accessibility.fixture.ts")).showSearchResults());
  const input = page.getByRole("searchbox", { name: "Search conversations" });
  await expect(input).toBeVisible();
  await input.focus();
  await input.dispatchEvent("keydown", { key: "Escape", isComposing: true });
  const folder = process.env.SESSION_SEARCH_EVIDENCE;
  if (folder) {
    await mkdir(folder, { recursive: true });
    await page.screenshot({ path: `${folder}/search-ime-${width}.png` });
  }
  await expect(input).toHaveValue("search");
  await input.dispatchEvent("keydown", { key: "Escape", keyCode: 229 });
  await expect(input).toHaveValue("search");
  const enterAllowed = await input.evaluate((element) => element.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }),
  ));
  expect(enterAllowed).toBe(true);
  const row = page.getByRole("button", { name: "search conversation history", exact: true });
  await input.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(row).toBeFocused();
  if (folder) await page.screenshot({ path: `${folder}/search-disclosure-focus-${width}.png` });
  await row.press("Space");
  await expect(row).toHaveAttribute("aria-expanded", "true");
  const hit = page.locator(".search-hit-row");
  await row.press("Tab");
  await expect(page.getByRole("button", { name: "Open Conversation", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Dismiss", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(hit).toBeFocused();
  if (folder) await page.screenshot({ path: `${folder}/search-results-keyboard-${width}.png` });
});
}

for (const width of [1440, 390]) {
  test(`Mod+Shift+F opens conversation search and focuses the search input at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    await waitForWorkbench(page);

    const input = page.getByRole("searchbox", { name: "Search conversations" });

    // First Mod+Shift+F mounts Search and focuses the input
    await page.keyboard.press("ControlOrMeta+Shift+F");
    await expect(input).toBeVisible();
    await expect(input).toBeFocused();

    // Typing goes directly into the search box; re-pressing Mod+Shift+F refocuses and selects it
    await page.keyboard.type("hello");
    await expect(input).toHaveValue("hello");
    await input.evaluate((el) => (el as HTMLInputElement).blur());
    await expect(input).not.toBeFocused();

    await page.keyboard.press("ControlOrMeta+Shift+F");
    await expect(input).toBeFocused();
    expect(
      await input.evaluate((el) => ({
        start: (el as HTMLInputElement).selectionStart,
        end: (el as HTMLInputElement).selectionEnd,
      })),
    ).toEqual({ start: 0, end: 5 });

    // Collapsing the sidebar then pressing Mod+Shift+F reopens and focuses the input
    if (width === 1440) {
      await page.keyboard.press("ControlOrMeta+b");
      await expect(input).not.toBeVisible();
      await page.keyboard.press("ControlOrMeta+Shift+F");
      await expect(input).toBeVisible();
      await expect(input).toBeFocused();
    }
  });
}

test("conversation search runs after IME composition ends", async ({ page }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  await page.keyboard.press("ControlOrMeta+Shift+F");
  const input = page.getByRole("searchbox", { name: "Search conversations" });
  await expect(input).toBeFocused();

  await page.evaluate(async () => {
    const { appScope } = await import("/tests/app-scope.ts");
    const { UiSessionSearchService } = await import("@harness/session-search/ui");
    const service = appScope().get(UiSessionSearchService);
    const original = service.search.bind(service);
    const calls: Array<{ immediate: boolean; query: string }> = [];
    Object.assign(window, { __sessionSearchCalls: calls });
    const mutable = service as unknown as { search: (immediate?: boolean) => void };
    mutable.search = (immediate) => {
      calls.push({ immediate: Boolean(immediate), query: service.query.value });
      original(immediate);
    };
  });

  await input.dispatchEvent("compositionstart");
  await input.evaluate((element: HTMLInputElement) => {
    element.value = "\u4e2d\u6587";
    element.dispatchEvent(new InputEvent("input", { bubbles: true, data: "\u4e2d\u6587", isComposing: true }));
  });
  await expect(input).toHaveValue("\u4e2d\u6587");
  expect(await page.evaluate(() => (window as Window & { __sessionSearchCalls?: unknown[] }).__sessionSearchCalls)).toEqual([]);

  await input.dispatchEvent("compositionend");
  await expect
    .poll(() => page.evaluate(() => (window as Window & { __sessionSearchCalls?: unknown[] }).__sessionSearchCalls))
    .toEqual([{ immediate: false, query: "\u4e2d\u6587" }]);
});

import { expect, test, waitForWorkbench } from "./fixtures.ts";

test("in-app browser keeps a background page sized and restores it without a reload", async ({
  page,
}) => {
  let visits = 0;
  await page.route(/^https?:\/\/[^/]+\.proxy\.localhost:\d+\//, async (route) => {
    visits++;
    await route.fulfill({
      contentType: "text/html",
      body: '<input aria-label="Draft" value="first">',
    });
  });
  await page.goto("/");
  await waitForWorkbench(page);
  await expect(page.getByRole("treeitem", { name: /^Scratch\b/ })).toBeVisible();
  await page.getByRole("button", { name: "globe Browser", exact: true }).click();
  const address = page.getByRole("textbox", { name: "Search DuckDuckGo or enter a URL" });
  await expect(address).toBeFocused();
  await address.fill("\u4e2d\u6587");
  await address.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await expect(page.getByRole("heading", { name: "In-App Browser" })).toBeVisible();
  await address.dispatchEvent("keydown", { key: "Escape", isComposing: true });
  await expect(address).toBeFocused();
  await expect(address).toHaveValue("\u4e2d\u6587");
  for (const invalid of [
    "javascript:alert(1)",
    "/relative/path",
    "https://guest:demo@example.test",
  ]) {
    await address.fill(invalid);
    await address.press("Enter");
    await expect(page.getByText(/Enter a valid HTTP/)).toBeVisible();
  }
  expect(visits).toBe(0);
  await address.fill("docs.example.test");
  await address.press("Enter");
  const frame = page.locator(".harness-browser-iframe-host iframe").first();
  const draft = frame.contentFrame().getByRole("textbox", { name: "Draft" });
  await draft.fill("unsaved changes");
  await expect(page.getByText(/Could not connect to this page/)).toBeVisible();
  await address.fill("draft query");
  await address.press("Escape");
  await expect(address).toHaveValue("https://docs.example.test/");
  const size = () => frame.evaluate((el) => [el.clientWidth, el.clientHeight]);
  const before = await size();
  expect(before[0]).toBeGreaterThan(100);
  await page.getByRole("button", { name: "More browser actions" }).click();
  await page.getByRole("menuitem", { name: "New Browser Tab" }).click();
  await expect(frame).toBeHidden();
  await expect(address).toBeFocused();
  expect(await size()).toEqual(before);
  const docs = page.getByRole("tab", { name: "docs.example.test", exact: true });
  await docs.click();
  await expect(draft).toHaveValue("unsaved changes");
  await expect(frame).toBeVisible();
  expect(visits).toBe(1);
  await address.focus();
  await docs.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect(address).toHaveValue("");
  await expect(address).toBeFocused();
  await page.getByRole("tab", { name: "Browser", exact: true }).press("ArrowLeft");
  await page.keyboard.press("Enter");
  await expect(address).toHaveValue("https://docs.example.test/");
  await expect(address).toBeFocused();
  await address.fill("\u4e2d\u6587 & browser");
  await page.getByRole("button", { name: "Search DuckDuckGo" }).click();
  await expect(address).toHaveValue(
    `https://duckduckgo.com/?q=${encodeURIComponent("\u4e2d\u6587 & browser")}`,
  );
  await expect.poll(() => visits).toBe(2);
  await address.fill("docs.example.test/design notes?view=July draft");
  await expect(page.getByRole("button", { name: "Go to address" })).toBeVisible();
  await address.press("Enter");
  await expect(address).toHaveValue("https://docs.example.test/design%20notes?view=July%20draft");
  await expect.poll(() => visits).toBe(3);
});

test("manual browser tabs recover their own pages in one split and forget closed pages", async ({
  page,
}) => {
  let visits = 0;
  await page.route(/^https?:\/\/[^/]+\.proxy\.localhost:\d+\//, async (route) => {
    visits++;
    await route.fulfill({ contentType: "text/html", body: '<input aria-label="Notes">' });
  });
  await page.goto("/");
  await waitForWorkbench(page);
  const owner = await page.evaluate(async () =>
    (await import("/tests/workbench-workspace.fixture.ts")).createPersistedSession({ send: false }),
  );
  await expect(page.getByRole("heading", { name: "New conversation", exact: true })).toBeVisible();
  const composer = page.getByRole("textbox", { name: "Message Harness" });
  await expect(composer).toBeEditable();
  const address = page.getByRole("textbox", { name: "Search DuckDuckGo or enter a URL" });
  const first = "https://docs.example.test/notes?day=2#saved";
  const second = "https://news.example.test/read";
  const rejected = await page.evaluate(async () => {
    const { appScope } = await import("/tests/app-scope.ts");
    const { UiCommandsService } = await import("@harness/ui-commands");
    try {
      await appScope()
        .get(UiCommandsService)
        .execute("browser.open", "https://guest:demo@docs.example.test/");
    } catch (error) {
      return String(error);
    }
  });
  await expect(address).toHaveCount(0);
  expect(rejected).toContain("without credentials");
  expect(rejected).not.toContain("guest:demo");
  expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain("guest:demo");
  for (const url of [first, second]) {
    await page.getByRole("button", { name: "globe Browser", exact: true }).click();
    await address.fill(url);
    await address.press("Enter");
    await expect(page.getByRole("tab", { name: new URL(url).hostname })).toBeVisible();
  }
  await address.fill("unsent search");
  await page.reload();
  await waitForWorkbench(page);
  await expect(composer).toBeEditable();
  const browsers = page.getByRole("tablist").filter({
    has: page.getByRole("tab", { name: "docs.example.test" }),
  });
  await expect(browsers.getByRole("tab")).toHaveCount(2);
  await expect(address).toHaveValue(second);
  await expect(address).not.toBeFocused();
  await address.fill("unfinished search");
  await composer.focus();
  await expect(address).toHaveValue(second);
  await expect(composer).toBeFocused();
  await address.focus();
  await expect(address).toHaveValue("unfinished search");
  await address.press("Escape");
  await expect(address).toHaveValue(second);
  await address.focus();
  await expect(address).toHaveValue(second);
  await composer.focus();
  expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain(
    "unfinished search",
  );
  const notes = page
    .locator(".harness-browser-iframe-host iframe:visible")
    .contentFrame()
    .getByRole("textbox", { name: "Notes" });
  await notes.fill("Keep reading here");
  const previousVisits = visits;
  await page.getByRole("treeitem", { name: "New session", exact: true }).click();
  await expect(browsers).toHaveCount(0);
  await page.locator(`[role="treeitem"][data-id="${owner}"]`).click();
  await expect(browsers.getByRole("tab")).toHaveCount(2);
  await expect(address).toHaveValue(second);
  await expect(notes).toHaveValue("Keep reading here");
  expect(visits).toEqual(previousVisits);
  await browsers.getByRole("tab", { name: "docs.example.test" }).click();
  await expect(address).toHaveValue(first);
  await expect(page.getByRole("button", { name: /Allow Agent|Take Over/ })).toHaveCount(0);
  await browsers.getByRole("button", { name: "Close docs.example.test" }).click();
  await expect(address).toHaveValue(second);
  const saved = await page.evaluate(
    (urls) =>
      urls.map((url) => ({
        tab: JSON.stringify(sessionStorage).includes(url),
        seed: JSON.stringify(localStorage).includes(url),
      })),
    [first, second],
  );
  expect(saved).toEqual([
    { tab: false, seed: false },
    { tab: true, seed: false },
  ]);
  await page.reload();
  await waitForWorkbench(page);
  await expect(address).toHaveValue(second);
  await expect(page.getByRole("tab", { name: "docs.example.test" })).toHaveCount(0);
  await page.evaluate(
    async (id) => (await import("/tests/workbench-workspace.fixture.ts")).removeSessions([id]),
    owner,
  );
});

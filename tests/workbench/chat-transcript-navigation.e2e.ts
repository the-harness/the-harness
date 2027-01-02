import { expect, test, type Page } from "./component-fixtures.ts";

test.setTimeout(60_000);

const fixture = "/tests/chat-transcript-navigation.fixture.ts";
const region = (page: Page) => page.getByRole("region", { name: "Messages", exact: true });
const gap = (page: Page) => region(page).evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight);
const act = (page: Page, action: "appendMessages" | "releaseOlder" | "latest") => page.evaluate(async ({fixture, action}) => (await import(fixture))[action](), { fixture, action });

async function mount(page: Page, count = 30, history = false, kind = "prompts") {
  await page.goto("/tests/empty.html");
  await page.evaluate(async ({fixture, count, history, kind}) => (await import(fixture)).mountNavigation(count, history, kind), {fixture, count, history, kind});
  await expect(region(page)).toBeVisible();
  if (count >= 15) await expect.poll(() => gap(page)).toBeLessThan(1);
}

test("scrollbar movement near the bottom pauses following new messages", async ({page}) => {
  await mount(page);
  await region(page).evaluate(el => { el.scrollTop -= 24; });
  const top = await region(page).evaluate(el => el.scrollTop);
  await act(page, "appendMessages");
  await expect.poll(() => region(page).evaluate(el => el.scrollTop)).toBe(top);
});

test("new messages preserve the first visible history row while reading earlier messages", async ({page}) => {
  await mount(page);
  await region(page).press("Home");
  await expect.poll(() => region(page).evaluate(el => el.scrollTop)).toBe(0);
  await act(page, "appendMessages");
  await expect(page.getByText("Request 1\nReview the result and continue.", {exact:true})).toBeVisible();
});

test("selecting across the transcript boundary pauses following new messages", async ({page}) => {
  await mount(page);
  await page.evaluate(() => {
    const range = document.createRange();
    range.setStart(document.querySelector("header")!.firstChild!, 0);
    range.setEndAfter(document.querySelector(".chat-row:last-child")!);
    const selection = getSelection()!; selection.removeAllRanges(); selection.addRange(range);
  });
  await act(page, "appendMessages");
  await expect(region(page)).not.toHaveClass(/following-latest/);
});

test("history completion preserves scroll movement made while the request is pending", async ({page}) => {
  await mount(page, 15, true);
  await region(page).press("Home");
  await expect(page.getByRole("status").filter({ hasText: "Loading earlier messages…" })).toBeVisible();
  await expect.poll(() => region(page).evaluate(el => el.scrollTop)).toBe(0);
  await region(page).evaluate(el => { el.scrollTop = 250; });
  const target = page.locator(".chat-row").filter({ hasText: /^Request 5\n/ });
  const top = await target.evaluate(el => el.getBoundingClientRect().top);
  await act(page, "releaseOlder");
  await expect.poll(async () => Math.abs(await target.evaluate(el => el.getBoundingClientRect().top) - top)).toBeLessThan(1);
});

test("jumping to latest during a history request stays at latest when the page arrives", async ({page}) => {
  await mount(page, 15, true);
  await region(page).press("Home");
  await expect(page.getByRole("status").filter({ hasText: "Loading earlier messages…" })).toBeVisible();
  await page.getByRole("button", {name:"Jump to latest",exact:true}).click();
  await act(page, "releaseOlder");
  await expect.poll(() => gap(page)).toBeLessThan(1);
});

test("auto-loading history preserves following when the short conversation fits", async ({page}) => {
  await mount(page, 2, true);
  await act(page, "releaseOlder");
  await act(page, "appendMessages");
  await expect(region(page)).toHaveClass(/following-latest/);
});

test("each consecutive response exposes its copy action", async ({page}) => {
  await mount(page, 3, false, "responses");
  const first = page.locator(".chat-row.assistant").first();
  await first.hover();
  await expect(first.getByRole("button", {name:"Copy response",exact:true})).toBeVisible();
});

test("editing a contributed transcript input does not pause follow when ArrowUp moves its caret", async ({page}) => {
  await mount(page, 15, false, "widget");
  const input = page.getByRole("textbox", {name:"Review note",exact:true});
  await input.focus();
  await input.press("ArrowUp");
  await act(page, "appendMessages");
  await expect(region(page)).toHaveClass(/following-latest/);
  await expect.poll(() => gap(page)).toBeLessThan(1);
});

test("a key handled by a contributed control does not change transcript following", async ({page}) => {
  await mount(page, 15, false, "widget");
  await page.getByRole("button", {name:"Custom navigation control",exact:true}).press("Home");
  await act(page, "appendMessages");
  await expect(region(page)).toHaveClass(/following-latest/);
  await expect.poll(() => gap(page)).toBeLessThan(1);
});

test("scrolling a nested transcript region leaves the outer transcript following latest", async ({page}) => {
  await mount(page, 15, false, "widget");
  const nested = page.getByRole("region", {name:"Nested review",exact:true});
  await nested.evaluate(el => { el.scrollTop = 100; });
  await nested.hover();
  await page.mouse.wheel(0, -30);
  await expect.poll(() => nested.evaluate(el => el.scrollTop)).toBeLessThan(100);
  await act(page, "appendMessages");
  await expect(region(page)).toHaveClass(/following-latest/);
  await expect.poll(() => gap(page)).toBeLessThan(1);
});

test("resizing and appending continue following latest when reading has not been paused", async ({page}) => {
  await mount(page);
  await page.setViewportSize({ width: 700, height: 600 });
  await act(page, "appendMessages");
  await expect.poll(() => gap(page)).toBeLessThan(1);
});

test("resizing and appending preserve a paused transcript at the start of the conversation", async ({page}) => {
  await mount(page);
  await region(page).press("Home");
  await expect.poll(() => region(page).evaluate(el => el.scrollTop)).toBe(0);
  await page.setViewportSize({ width: 700, height: 600 });
  await act(page, "appendMessages");
  await expect.poll(() => region(page).evaluate(el => el.scrollTop)).toBe(0);
});

test("unchanged messages gaining asynchronous height keep following latest", async ({ page }) => {
  await mount(page);
  const grow = () => region(page).locator(".chat-row").last().evaluate(row => {
    const rendered = document.createElement("div");
    rendered.style.height = "320px";
    rendered.textContent = "Asynchronously rendered content";
    row.append(rendered);
  });
  await grow();
  await expect.poll(() => gap(page)).toBeLessThan(1);
  await region(page).press("ArrowUp");
  await expect(region(page)).not.toHaveClass(/following-latest/);
  const top = await region(page).evaluate(el => el.scrollTop);
  await grow();
  await expect.poll(() => gap(page)).toBeGreaterThan(300);
  await expect.poll(() => region(page).evaluate(el => el.scrollTop)).toBe(top);
});

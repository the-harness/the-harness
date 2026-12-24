import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "./fixtures.ts";

test.setTimeout(60_000);

const fixture = "/tests/chat-transcript-navigation.fixture.ts";
const artifacts = "temp/artifacts/web-ux-dec09-transcript";
mkdirSync(artifacts, { recursive: true });
const region = (page: Page) => page.getByRole("region", { name: "Messages", exact: true });
const gap = (page: Page) => region(page).evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight);
const act = (page: Page, action: "appendMessages" | "releaseOlder" | "latest") => page.evaluate(async ({fixture, action}) => (await import(fixture))[action](), { fixture, action });

async function mount(page: Page, count = 30, history = false, kind = "prompts") {
  await page.route("**/transcript-navigation-fixture", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div>' }));
  await page.goto("/transcript-navigation-fixture");
  await page.evaluate(async ({fixture, count, history, kind}) => (await import(fixture)).mountNavigation(count, history, kind), {fixture, count, history, kind});
  await expect(region(page)).toBeVisible();
  if (count >= 15) await expect.poll(() => gap(page)).toBeLessThan(1);
}

async function evidence(page: Page, id: string) {
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const path = `${artifacts}/${id}-${process.env.UX_PHASE ?? "after"}.png`;
  if (process.env.UX_EVIDENCE_CAPTURE) {
    await (await import(process.env.UX_EVIDENCE_CAPTURE)).capture(page, path, { scenario: id, phase: process.env.UX_PHASE ?? "after", fixture });
  } else await page.screenshot({ path, animations: "disabled" });
}

test("scrollbar movement near the bottom pauses following new messages", async ({page}) => {
  await mount(page);
  await region(page).evaluate(el => { el.scrollTop -= 24; });
  const top = await region(page).evaluate(el => el.scrollTop);
  await act(page, "appendMessages");
  await evidence(page, "scrollbar-follow");
  await expect.poll(() => region(page).evaluate(el => el.scrollTop)).toBe(top);
});

test("new messages preserve the first visible history row while reading earlier messages", async ({page}) => {
  await mount(page);
  await region(page).press("Home");
  await expect.poll(() => region(page).evaluate(el => el.scrollTop)).toBe(0);
  await act(page, "appendMessages");
  await evidence(page, "retained-history");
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
  await evidence(page, "cross-boundary-selection");
  await expect(region(page)).not.toHaveClass(/following-latest/);
});

test("history completion preserves scroll movement made while the request is pending", async ({page}) => {
  await mount(page, 15, true);
  await region(page).press("Home");
  await expect(page.getByRole("button", {name:"Loading earlier messages…",exact:true})).toBeDisabled();
  await expect.poll(() => region(page).evaluate(el => el.scrollTop)).toBe(0);
  await region(page).evaluate(el => { el.scrollTop = 250; });
  const target = page.locator(".chat-row").filter({ hasText: /^Request 5\n/ });
  const top = await target.evaluate(el => el.getBoundingClientRect().top);
  await act(page, "releaseOlder");
  await evidence(page, "history-pending-scroll");
  await expect.poll(async () => Math.abs(await target.evaluate(el => el.getBoundingClientRect().top) - top)).toBeLessThan(1);
});

test("jumping to latest during a history request stays at latest when the page arrives", async ({page}) => {
  await mount(page, 15, true);
  await region(page).press("Home");
  await expect(page.getByRole("button", {name:"Loading earlier messages…",exact:true})).toBeDisabled();
  await page.getByRole("button", {name:"Jump to latest",exact:true}).click();
  await act(page, "releaseOlder");
  await evidence(page, "history-jump-latest");
  await expect.poll(() => gap(page)).toBeLessThan(1);
});

test("loading history explicitly pauses following even when the short conversation fits", async ({page}) => {
  await mount(page, 2, true);
  await page.getByRole("button", {name:"Load earlier messages",exact:true}).click();
  await act(page, "releaseOlder");
  await act(page, "appendMessages");
  await evidence(page, "short-history-follow");
  await expect(region(page)).not.toHaveClass(/following-latest/);
});

test("each consecutive response exposes its copy action", async ({page}) => {
  await mount(page, 3, false, "responses");
  const first = page.locator(".chat-row.assistant").first();
  await first.hover();
  await evidence(page, "consecutive-response-copy");
  await expect(first.getByRole("button", {name:"Copy response",exact:true})).toBeVisible();
});

test("editing a contributed transcript input does not pause follow when ArrowUp moves its caret", async ({page}) => {
  await mount(page, 15, false, "widget");
  const input = page.getByRole("textbox", {name:"Review note",exact:true});
  await input.focus();
  await input.press("ArrowUp");
  await act(page, "appendMessages");
  await evidence(page, "widget-caret-follow");
  await expect(region(page)).toHaveClass(/following-latest/);
  await expect.poll(() => gap(page)).toBeLessThan(1);
});

test("a key handled by a contributed control does not change transcript following", async ({page}) => {
  await mount(page, 15, false, "widget");
  await page.getByRole("button", {name:"Custom navigation control",exact:true}).press("Home");
  await act(page, "appendMessages");
  await evidence(page, "handled-key-follow");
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
  await evidence(page, "nested-wheel-follow");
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

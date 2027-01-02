import { expect, type Page } from "./component-fixtures.ts";

export const transcriptNextOptions = { permissions: ["clipboard-read", "clipboard-write"], ...(process.env.UX_NARROW === "1" ? { viewport: { width: 390, height: 844 } } : {}) };

export async function mount(page: Page, kind: string, text = "") {
  await page.goto("/tests/empty.html");
  await page.evaluate(async ({ kind, text }) => (await import("/tests/chat-transcript-next.fixture.ts")).mountTranscriptNext(kind, text), { kind, text });
  await expect(page.locator("main")).toBeVisible();
}

export async function copy(page: Page, selector: string, partial = false) {
  await page.locator(selector).evaluate((element, partial) => {
    const range = document.createRange();
    if (partial) {
      const text = element.querySelector("span span")!.firstChild!;
      range.setStart(text, 6); range.setEnd(text, 10);
    } else range.selectNodeContents(element);
    const selection = getSelection()!;
    selection.removeAllRanges(); selection.addRange(range);
  }, partial);
  await page.keyboard.press("ControlOrMeta+c");
  return page.evaluate(() => navigator.clipboard.readText());
}

import { mkdirSync } from "node:fs";
import { expect, type Page } from "./fixtures.ts";

const artifacts = "temp/artifacts/web-ux-next/transcript";
mkdirSync(artifacts, { recursive: true });
export const transcriptNextOptions = { permissions: ["clipboard-read", "clipboard-write"], ...(process.env.UX_NARROW === "1" ? { viewport: { width: 390, height: 844 } } : {}) };

export async function mount(page: Page, kind: string, text = "") {
  await page.route("**/transcript-next-fixture", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }));
  await page.goto("/transcript-next-fixture");
  await page.evaluate(async ({ kind, text }) => (await import("/tests/chat-transcript-next.fixture.ts")).mountTranscriptNext(kind, text), { kind, text });
  await expect(page.locator("main")).toBeVisible();
}

export async function evidence(page: Page, id: string, copied?: string) {
  if (copied !== undefined) await page.evaluate(text => {
    const output = document.createElement("pre");
    output.style.cssText = "white-space:pre-wrap;padding:16px;margin-top:24px;border:1px solid #555";
    output.textContent = `Clipboard: ${JSON.stringify(text)}`;
    document.querySelector("main")!.append(output);
    getSelection()?.removeAllRanges();
  }, copied);
  await page.screenshot({ path: `${artifacts}/${id}-${process.env.UX_PHASE ?? (process.env.UX_NARROW === "1" ? "narrow" : "after")}.png`, animations: "disabled" });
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

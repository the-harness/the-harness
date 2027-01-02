import { expect, test, type Page } from "./component-fixtures.ts";

async function mount(page: Page, options: { text: string; code?: boolean; width?: number }) {
  await page.goto("/tests/empty.html");
  await page.evaluate(async options => (await import("/tests/web-ux-dec09-markdown.fixture.ts")).mountMarkdownAudit(options), options);
  await expect(page.locator(".markdown")).toBeVisible();
}

test("copied nested list continuation paragraphs keep their indentation", async ({ page }) => {
  await mount(page, { text: "1. Parent\n   1. Nested first\n\n      Nested paragraph\n   2. Nested second\n2. Next parent" });
  const copied = await page.locator(".markdown").evaluate(root => {
    const range = document.createRange();
    range.selectNodeContents(root);
    const selection = getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    const data = new DataTransfer();
    root.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: data }));
    selection.removeAllRanges();
    const text = data.getData("text/plain");
    const output = document.createElement("pre");
    output.textContent = "Copied text\n" + text;
    output.style.cssText = "white-space:pre-wrap;border:1px solid var(--border);padding:12px;margin-top:24px";
    document.querySelector("main")!.append(output);
    return text;
  });
  expect(copied).toContain("\n     Nested paragraph");
  expect(copied).toContain("\n  2. Nested second");
});

test("code line numbers remain visible during horizontal scrolling", async ({ page }) => {
  await mount(page, { code: true, text: "first " + "longtoken ".repeat(50) + "\nsecond " + "longtoken ".repeat(50), width: 520 });
  await page.evaluate(async () => (await import("/tests/web-ux-dec09-markdown.fixture.ts")).wrapAuditCode(false));
  const pre = page.locator(".md-code-pre");
  await expect.poll(() => pre.evaluate(element => element.scrollWidth - element.clientWidth)).toBeGreaterThan(500);
  await pre.evaluate(element => { element.scrollLeft = 240; });
  await expect.poll(() => pre.evaluate(element => {
    const style = getComputedStyle(element.querySelector(".line")!, "::before");
    const translation = new DOMMatrixReadOnly(style.transform).m41;
    return parseFloat(style.left) + translation - element.scrollLeft;
  })).toBeGreaterThanOrEqual(0);
});

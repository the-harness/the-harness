import { expect, test, type Page } from "./fixtures.ts";

async function mount(page: Page, kind: string, text: string) {
  await page.route("**/chat-content-fixture", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }));
  await page.goto("/chat-content-fixture");
  await page.evaluate(async ({kind, text}) => (await import("/tests/chat-content-regressions.fixture.ts")).mountChatContent(kind, text), {kind, text});
  await expect(page.locator("main")).toBeVisible();
}

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

test("copy code preserves the complete original trailing whitespace", async ({ page }) => {
  const code = "first line\n\n\n";
  await mount(page, "code", code);
  await page.getByRole("button", {name:"Copy code", exact:true}).click();
  await page.evaluate(async () => {
    const output = document.createElement("pre");
    output.textContent = "Clipboard: " + JSON.stringify(await navigator.clipboard.readText());
    document.querySelector("main")!.append(output);
  });
  await page.screenshot({path: "temp/artifacts/chat-content-copy.png"});
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(code);
});

test("long fence language stays on one line inside the code header", async ({ page }) => {
  await mount(page, "markdown", "```" + "unknown-language-".repeat(20) + "\nhello\n```");
  const button = page.getByRole("button", {name:"Copy code", exact:true});
  await expect(button).toBeVisible();
  await page.screenshot({path: process.env.CHAT_CONTENT_SCREENSHOT ?? "temp/artifacts/chat-content-header.png"});
  const head = await page.locator(".md-code-head").boundingBox();
  const bounds = await button.boundingBox();
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(head!.x + head!.width);
  const language = await page.locator(".md-code-lang").boundingBox();
  expect(language!.y).toBeGreaterThanOrEqual(head!.y);
  expect(language!.y + language!.height).toBeLessThanOrEqual(head!.y + head!.height);
});

test("long run error tokens wrap inside the transcript width", async ({ page }) => {
  await mount(page, "stop", "request_".repeat(60));
  await page.screenshot({path: process.env.CHAT_CONTENT_SCREENSHOT ?? "temp/artifacts/chat-content-stop.png"});
  expect(await page.locator("main").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("table CSV copying preserves significant whitespace inside inline code", async ({ page }) => {
  await mount(page, "markdown", "| Command |\n| --- |\n| `a  b` |");
  await page.getByRole("button", { name: "Copy as CSV", exact: true }).click();
  await page.evaluate(async () => {
    const output = document.createElement("pre");
    output.textContent = "Clipboard: " + JSON.stringify(await navigator.clipboard.readText());
    document.querySelector("main")!.append(output);
  });
  await page.screenshot({path: "temp/artifacts/chat-content-csv.png"});
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("Command\na  b");
});

test("rich copy excludes code headers and preserves paragraph code and table whitespace", async ({ page }) => {
  await mount(page, "markdown", "First paragraph.\n\nSecond paragraph.\n\n```typescript\nconst ready = true;\n\n  indented();\n```\n\n| Left | Right |\n| --- | --- |\n| a | b |");
  const copied = await page.locator(".markdown").evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    const data = new DataTransfer();
    el.dispatchEvent(new ClipboardEvent("copy", {bubbles:true, cancelable:true, clipboardData:data}));
    const output = document.createElement("pre");
    output.textContent = "Clipboard:\n" + JSON.stringify(data.getData("text/plain"));
    document.querySelector("main")!.append(output);
    selection.removeAllRanges();
    return { plain: data.getData("text/plain"), html: data.getData("text/html") };
  });
  await page.screenshot({path: "temp/artifacts/chat-content-rich-copy.png"});
  expect(copied.plain).not.toContain("typescript");
  expect(copied.plain).toContain("First paragraph.\n\nSecond paragraph.");
  expect(copied.plain).toContain("const ready = true;\n\n  indented();");
  expect(copied.plain).toContain("Left\tRight\na\tb");
  expect(copied.html).not.toContain("md-code-head");
  const codeOnly = await page.locator(".md-code-pre code").evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    const data = new DataTransfer();
    el.dispatchEvent(new ClipboardEvent("copy", {bubbles:true, cancelable:true, clipboardData:data}));
    return data.getData("text/plain");
  });
  expect(codeOnly).toBe("const ready = true;\n\n  indented();\n");
});

test("sanitized rich copy retains image HTML without loading a second image", async ({ page }) => {
  let requests = 0;
  await page.route("**/copy-resource.svg", route => {
    requests++;
    return route.fulfill({ contentType: "image/svg+xml", headers: { "cache-control": "no-store" }, body: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="blue"/></svg>' });
  });
  await mount(page, "markdown", "Image:\n\n![Preview](/copy-resource.svg)");
  await expect(page.locator(".markdown img")).toBeVisible();
  await expect.poll(() => requests).toBe(1);
  const html = await page.locator(".markdown").evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    const data = new DataTransfer();
    el.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: data }));
    return data.getData("text/html");
  });
  expect(html).toContain('src="/copy-resource.svg"');
  await page.waitForLoadState("networkidle");
  expect(requests).toBe(1);
});

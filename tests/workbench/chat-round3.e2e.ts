import { expect, test, type Page } from "./fixtures.ts";

async function mount(page: Page, kind: string, text = "") {
  await page.route("**/chat-round3-fixture", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div>' }));
  await page.goto("/chat-round3-fixture");
  await page.evaluate(async ({kind, text}) => (await import("/tests/chat-round3.fixture.ts")).mountChatContent(kind, text), {kind, text});
  await expect(page.locator("main")).toBeVisible();
}
const screenshot = (page: Page, id: string) => page.screenshot({path: `temp/artifacts/chat-round3/${id}-${process.env.UX_PHASE ?? "after"}.png`});

test("grouped tool history loads the earlier page on the first click", async ({ page }) => {
  await mount(page, "history");
  await page.getByRole("button", {name: "Load earlier messages", exact:true}).click();
  await screenshot(page, "history");
  await expect(page.getByText("Earlier release requirements.", {exact:true})).toBeVisible();
});

test("a code context menu never copies text selected beyond that code block", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await mount(page, "markdown", "```ts\nconst reviewed = true;\n```\n\nPrivate notes outside this code block.");
  await page.locator(".markdown").evaluate(el => {
    const range = document.createRange();
    range.setStart(el.querySelector("code")!.firstChild!, 0);
    range.setEndAfter(el.lastChild!);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page.locator(".md-code-pre").click({button:"right"});
  const copy = page.getByRole("menu", {name:"Code actions",exact:true}).getByRole("menuitem",{name:"Copy",exact:true});
  await expect(page.getByRole("menu", {name:"Code actions",exact:true})).toHaveCSS("opacity","1");
  await screenshot(page,"selection");
  await expect(copy).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu", {name:"Code actions",exact:true})).toBeHidden();
  await page.locator(".md-code-pre code").evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page.locator(".md-code-pre").click({button:"right"});
  await copy.click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("const reviewed = true;");
});

test("URL image attachments render a thumbnail and open the original preview", async ({ page }) => {
  await page.route("**/release-diagram.svg", route => route.fulfill({ contentType:"image/svg+xml",body:'<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120"><rect width="240" height="120" fill="#2255aa"/><text x="16" y="60" fill="white">Release → Review</text></svg>' }));
  await mount(page,"image-url");
  await screenshot(page,"url-image");
  await expect(page.getByRole("button",{name:"Preview release-diagram.svg",exact:true})).toBeVisible();
  await expect(page.locator(".prompt-image img")).toHaveJSProperty("naturalWidth",240);
  await page.getByRole("button",{name:"Preview release-diagram.svg",exact:true}).click();
  await expect(page.getByRole("dialog",{name:"Image preview"}).locator("img")).toHaveJSProperty("naturalWidth",240);
});

test.describe("touch disclosures", () => {
test.use({ hasTouch: true, isMobile: true, viewport: {width:390,height:844} });
test("touch thought disclosures show their expansion indicator before interaction", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await mount(page,"thinking");
  await screenshot(page,"touch-thought");
  await expect(page.locator(".think-car")).toHaveCSS("opacity","1");
  await page.locator(".think-head").tap();
  await expect(page.locator(".think-head")).toHaveAttribute("aria-expanded","true");
});
});

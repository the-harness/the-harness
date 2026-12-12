import { expect, test, type Page } from "./fixtures.ts";

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

async function mount(page: Page, options: { text: string; code?: boolean; streaming?: boolean; width?: number }) {
  await page.route("**/markdown-audit", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }));
  await page.goto("/markdown-audit");
  await page.evaluate(async options => (await import("/tests/web-ux-dec09-markdown.fixture.ts")).mountMarkdownAudit(options), options);
  await expect(page.locator(".markdown")).toBeVisible();
}

async function diagram(page: Page) {
  await page.route("**/audit-diagram.svg", route => route.fulfill({
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="180"><rect width="640" height="180" fill="#185fa0"/><text x="24" y="100" fill="white" font-size="28">Architecture diagram</text></svg>',
  }));
}

async function evidence(page: Page, name: string) {
  if (!process.env.UX_EVIDENCE_DIR) return;
  await page.locator(".image-lightbox-backdrop img").evaluateAll(images =>
    Promise.all(images.map(image => (image as HTMLImageElement).decode().catch(() => {}))),
  );
  await page.screenshot({ path: `${process.env.UX_EVIDENCE_DIR}/${name}-${process.env.UX_PHASE ?? "after"}.png`, animations: "disabled" });
}

test("inline code visibly preserves meaningful repeated spaces", async ({ page }) => {
  await mount(page, { text: "Run `a  b` exactly as shown." });
  await evidence(page, "inline-code-spacing");
  expect(await page.locator("code").innerText()).toBe("a  b");
});

test("fragment links scroll and focus a heading in their own response", async ({ page }) => {
  await mount(page, { text: "[Jump to details](#release-details)\n\n" + "Intervening paragraph.\n\n".repeat(35) + "## Release details\n\nThe release is ready." });
  await page.locator("a").click();
  await evidence(page, "fragment-navigation");
  await expect(page.getByRole("heading", { name: "Release details", exact: true })).toBeFocused();
  await expect(page.getByRole("heading", { name: "Release details", exact: true })).toBeInViewport();
});

test("links expose their visible wording as the accessible name", async ({ page }) => {
  await mount(page, { text: "[Read the installation guide](https://example.com/docs/install)" });
  await evidence(page, "link-accessible-name");
  await expect(page.getByRole("link", { name: "Read the installation guide", exact: true })).toBeVisible();
});

test("clicking a Markdown image opens a usable preview", async ({ page }) => {
  await diagram(page);
  await mount(page, { text: "![Architecture diagram](/audit-diagram.svg)" });
  await expect(page.locator(".markdown img")).toBeVisible();
  await page.locator(".markdown img").click();
  await evidence(page, "image-preview");
  await expect(page.getByRole("dialog", { name: "Image preview" })).toBeVisible();
  await page.getByRole("button", { name: "Close image preview" }).click();
  await expect(page.locator(".markdown img")).toBeFocused();
});

test("Markdown image previews support keyboard activation and focus return", async ({ page }) => {
  await diagram(page);
  await mount(page, { text: "![Architecture diagram](/audit-diagram.svg)" });
  const image = page.locator(".markdown img");
  await expect(image).toBeVisible();
  await image.focus();
  await image.press("Enter");
  await evidence(page, "image-keyboard-preview");
  await expect(page.getByRole("dialog", { name: "Image preview" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(image).toBeFocused();
  await image.press("Space");
  await expect(page.getByRole("dialog", { name: "Image preview" })).toBeVisible();
});

test("linked Markdown images follow the containing link", async ({ page, context }) => {
  await diagram(page);
  await page.route("https://example.com/architecture", route => route.fulfill({ contentType: "text/html", body: "Architecture destination" }));
  await mount(page, { text: "[![Architecture diagram](/audit-diagram.svg)](https://example.com/architecture)" });
  const destination = context.waitForEvent("page", { timeout: 2000 });
  await page.locator(".markdown img").click();
  await evidence(page, "linked-image-navigation");
  const opened = await destination;
  await expect(opened).toHaveURL("https://example.com/architecture");
});

test("failed Markdown images retain their identifying description", async ({ page }) => {
  await page.route("**/missing-audit.png", route => route.fulfill({ status: 404, body: "missing" }));
  await mount(page, { text: "![Deployment architecture](/missing-audit.png)" });
  await expect(page.locator(".markdown img")).toHaveCount(0);
  await evidence(page, "failed-image-description");
  await expect(page.locator(".markdown")).toContainText("Deployment architecture");
});

test("CSV copying retains a failed image's description", async ({ page }) => {
  await page.route("**/missing-audit.png", route => route.fulfill({ status: 404, body: "missing" }));
  await mount(page, { text: "| Diagram |\n| --- |\n| ![Deployment architecture](/missing-audit.png) |" });
  await expect(page.locator(".markdown img")).toHaveCount(0);
  await page.getByRole("button", { name: "Copy as CSV", exact: true }).click();
  await evidence(page, "failed-image-csv");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("Diagram\nDeployment architecture");
});

test("table columns can be resized with the keyboard", async ({ page }) => {
  await mount(page, { text: "| Package | Description |\n| --- | --- |\n| ui-markdown | Markdown rendering |" });
  const first = page.locator("thead th").first();
  const before = (await first.boundingBox())!.width;
  await page.getByRole("button", { name: "Resize columns 1 and 2" }).press("ArrowRight");
  await evidence(page, "table-keyboard-resize");
  expect((await first.boundingBox())!.width).toBeGreaterThan(before + 5);
});

test("table copying announces success to assistive technology", async ({ page }) => {
  await mount(page, { text: "| Package |\n| --- |\n| ui-markdown |" });
  await page.getByRole("button", { name: "Copy as CSV", exact: true }).click();
  await evidence(page, "table-copy-announcement");
  await expect(page.getByRole("status")).toContainText("CSV copied");
});

test("changing streamed code clears obsolete copied feedback", async ({ page }) => {
  await mount(page, { code: true, streaming: true, text: "const first = true;" });
  await page.getByRole("button", { name: "Copy code", exact: true }).click();
  await expect(page.getByRole("button", { name: "Code copied", exact: true })).toBeVisible();
  await page.evaluate(async () => (await import("/tests/web-ux-dec09-markdown.fixture.ts")).updateMarkdownAudit("const second = true;", true));
  await evidence(page, "streaming-copy-feedback");
  await expect(page.getByRole("button", { name: "Copy code", exact: true })).toBeVisible({ timeout: 600 });
});

test("highlighted code preserves every trailing newline in its rendered content", async ({ page }) => {
  const text = "const ready = true;\n\n\n";
  await mount(page, { code: true, text });
  await page.evaluate(async () => (await import("/tests/web-ux-dec09-markdown.fixture.ts")).loadHighlighting());
  await evidence(page, "highlighted-trailing-newline");
  await expect.poll(() => page.locator(".md-code-pre code").textContent()).toBe(text);
});

test("the final empty code line has room for its line number", async ({ page }) => {
  await mount(page, { code: true, text: "const ready = true;\n\n" });
  await page.evaluate(async () => (await import("/tests/web-ux-dec09-markdown.fixture.ts")).loadHighlighting());
  await evidence(page, "empty-line-number");
  const layout = await page.locator(".md-code-pre").evaluate(el => ({
    height: el.clientHeight,
    lineHeight: parseFloat(getComputedStyle(el).lineHeight),
    padding: parseFloat(getComputedStyle(el).paddingTop) + parseFloat(getComputedStyle(el).paddingBottom),
  }));
  expect(layout.height).toBeGreaterThanOrEqual(layout.lineHeight * 3 + layout.padding - 1);
});

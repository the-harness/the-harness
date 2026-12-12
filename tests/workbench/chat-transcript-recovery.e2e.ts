import { mkdirSync } from "node:fs";
import { parseJsonFrame, stringifyJsonFrame } from "../helpers/transport-frames.ts";
import { expect, test, type Page } from "./fixtures.ts";
import { chatAuditOptions, mount } from "./chat-audit.helpers.ts";

test.use(chatAuditOptions);
const artifacts = "temp/artifacts/web-ux-dec08/ux100-transcript";
mkdirSync(artifacts, { recursive: true });

async function evidence(page: Page, id: string, copied?: string) {
  if (copied !== undefined) await page.evaluate(text => {
    const result = document.createElement("pre");
    result.textContent = `Copied text: ${JSON.stringify(text)}`;
    result.style.cssText = "white-space:pre-wrap;margin:24px;padding:16px;border:1px solid #555";
    document.querySelector("main")!.append(result);
  }, copied);
  await page.screenshot({ path: `${artifacts}/${id}-${process.env.UX_PHASE ?? "after"}.png`, animations: "disabled" });
}

async function selectedCopy(page: Page, selector: string) {
  return page.locator(".markdown").evaluate((root, selector) => {
    const range = document.createRange();
    range.selectNodeContents(root.querySelector(selector)!);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    const data = new DataTransfer();
    root.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: data }));
    selection.removeAllRanges();
    return { plain: data.getData("text/plain"), html: data.getData("text/html") };
  }, selector);
}

test("copying just inline code preserves its meaningful double spaces", async ({ page }) => {
  await mount(page, "Run `a  b` exactly as shown.");
  const copied = await selectedCopy(page, "code");
  await evidence(page, "partial-code-spaces", copied.plain);
  expect(copied.plain).toBe("a  b");
  expect(copied.html).toContain("<code");
});

test("copying ordered-list contents keeps numbering and the list start", async ({ page }) => {
  await mount(page, "3. Build the release\n4. Verify the release");
  const copied = await selectedCopy(page, "ol");
  await evidence(page, "partial-ordered-list", copied.plain);
  expect(copied.plain).toContain("3. Build the release");
  expect(copied.plain).toContain("4. Verify the release");
  expect(copied.html).toContain("<ol");
});

test("copying a middle item keeps its original ordinal in a rendered HTML list", async ({ page }) => {
  await mount(page, '<ol start="3"><li>Build the release</li><li>Verify the release</li><li>Publish the release</li></ol>');
  const copied = await selectedCopy(page, "ol > li:nth-child(2)");
  await evidence(page, "partial-single-list-item", copied.plain);
  expect(copied.plain).toContain("4. Verify the release");
  expect(copied.html).toContain('value="4"');
});

test("copying a list tail keeps the original ordinals in a rendered HTML list", async ({ page }) => {
  await mount(page, '<ol start="3"><li>Build the release</li><li>Verify the release</li><li>Publish the release</li></ol>');
  const copied = await page.locator(".markdown").evaluate(root => {
    const items = root.querySelectorAll("ol > li");
    const range = document.createRange();
    range.setStartBefore(items[1]!); range.setEndAfter(items[2]!);
    const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
    const data = new DataTransfer(); root.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: data }));
    selection.removeAllRanges(); return { plain: data.getData("text/plain"), html: data.getData("text/html") };
  });
  await evidence(page, "partial-list-tail", copied.plain);
  expect(copied.plain).toContain("4. Verify the release");
  expect(copied.plain).toContain("5. Publish the release");
  expect(copied.html).toContain('value="4"');
  expect(copied.html).toContain('value="5"');
});

test("rich copied relative links retain their destination in another editor", async ({ page }) => {
  await mount(page, "[Read the guide](/docs/guide)");
  const copied = await selectedCopy(page, "p");
  await page.evaluate(html => {
    const result = document.createElement("pre");
    result.textContent = `Rich copy: ${html}`;
    document.querySelector("main")!.append(result);
  }, copied.html);
  await evidence(page, "relative-copy-link");
  expect(copied.html).toContain(`href="${new URL("/docs/guide", page.url()).href}"`);
});

test("CSV exports retain formula source instead of flattening superscripts", async ({ page }) => {
  await mount(page, "| Formula |\n| --- |\n| $x^2 + y^2$ |");
  await expect(page.locator(".katex")).toBeVisible();
  await page.getByRole("button", { name: "Copy as CSV", exact: true }).click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  await evidence(page, "csv-formula", copied);
  expect(copied).toBe("Formula\n$x^2 + y^2$");
});

const image = "![Architecture diagram](https://example.com/diagram.png)";
test("CSV exports retain image descriptions in otherwise empty cells", async ({ page }) => {
  await page.route("https://example.com/diagram.png", route => route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="60"><rect width="100" height="60" fill="#2676c7"/></svg>' }));
  await mount(page, `| Image |\n| --- |\n| ${image} |`);
  await page.getByRole("button", { name: "Copy as CSV", exact: true }).click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  await evidence(page, "csv-image-description", copied);
  expect(copied).toBe("Image\nArchitecture diagram");
});

test("selected Markdown keeps image descriptions in plain text", async ({ page }) => {
  await page.route("https://example.com/diagram.png", route => route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="60"><rect width="100" height="60" fill="#2676c7"/></svg>' }));
  await mount(page, `The plan:\n\n${image}`);
  const copied = await page.locator(".markdown").evaluate(root => {
    const range = document.createRange(); range.selectNodeContents(root);
    const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
    const data = new DataTransfer(); root.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: data }));
    selection.removeAllRanges(); return { plain: data.getData("text/plain"), html: data.getData("text/html") };
  });
  await evidence(page, "selection-image-description", copied.plain);
  expect(copied.plain).toContain("Architecture diagram");
  expect(copied.html).toContain('<img');
});

test("saved transcript attachments remain visible while their reads are pending", async ({ page }) => {
  let reads = 0;
  await page.routeWebSocket(url => url.pathname === "/api/transport/ws", socket => {
    const server = socket.connectToServer();
    socket.onMessage(message => {
      const frame = parseJsonFrame(message);
      if (frame.type === "request" && frame.route === "rpc:images.read") { reads++; return; }
      server.send(message);
    });
    server.onMessage(message => socket.send(message));
  });
  await mount(page, "", true);
  await expect.poll(() => reads).toBe(2);
  await evidence(page, "saved-image-pending");
  await expect(page.getByRole("status").filter({ hasText: "Loading first.png" })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Loading second.png" })).toBeVisible();
});

test("failed saved transcript attachments show their names and can be retried", async ({ page }) => {
  const attempts = new Map<string, number>();
  await page.routeWebSocket(url => url.pathname === "/api/transport/ws", socket => {
    const server = socket.connectToServer();
    socket.onMessage(message => {
      const frame = parseJsonFrame(message);
      if (frame.type === "request" && frame.route === "rpc:images.read") {
        const id = frame.body.id;
        const attempt = (attempts.get(id) ?? 0) + 1; attempts.set(id, attempt);
        if (attempt === 1) { socket.send(stringifyJsonFrame({ type: "response", id: frame.id, ok: false, error: "Temporary image read failure" })); return; }
      }
      server.send(message);
    });
    server.onMessage(message => socket.send(message));
  });
  const [first] = await mount(page, "", true);
  await expect.poll(() => attempts.size).toBe(2);
  await evidence(page, "saved-image-failure");
  await page.getByRole("button", { name: "Retry first.png", exact: true }).click();
  await expect(page.getByRole("button", { name: "Preview first.png", exact: true })).toBeVisible();
  expect(attempts.get(first!)).toBe(2);
});

test("image previews explain when an image cannot be decoded or loaded", async ({ page }) => {
  await page.route("**/missing-preview.png", route => route.fulfill({ status: 404, body: "missing" }));
  await page.goto("/tests/chat-audit.fixture.html");
  await page.evaluate(async () => (await import("/tests/chat-audit.fixture.ts")).mountImagePreview("/missing-preview.png"));
  const dialog = page.getByRole("dialog", { name: "Image preview" });
  await expect(dialog).toBeVisible();
  await expect.poll(() => dialog.locator("img").evaluate(img => (img as HTMLImageElement).complete)).toBe(true);
  await evidence(page, "preview-load-failure");
  await expect(dialog.getByRole("status")).toContainText("Image could not be loaded");
});

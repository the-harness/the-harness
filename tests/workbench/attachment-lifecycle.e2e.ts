import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "./fixtures.ts";
import { image } from "./composer-next-helpers.ts";

const evidence = process.env.ATTACHMENT_LIFECYCLE_EVIDENCE;
async function capture(page: Page, name: string) {
  if (!evidence) return;
  mkdirSync(evidence, { recursive: true });
  await page.screenshot({ path: join(evidence, `${name}.png`) });
}
async function fixture(page: Page, method: string, ...args: unknown[]) {
  return page.evaluate(async ({ method, args }) => {
    const fixture = await import("/tests/attachment-lifecycle.fixture.ts");
    return (fixture[method as keyof typeof fixture] as (...args: never[]) => unknown)(...args as never[]);
  }, { method, args });
}
async function open(page: Page, mode = "") {
  await page.goto(`/tests/attachment-lifecycle.fixture.html?mode=${mode}`);
  await expect(page.locator("#app[data-v-app]")).toBeVisible();
}

test("an uploading attachment keeps its open preview and keyboard focus after storage takes over", async ({ page }) => {
  await open(page);
  await fixture(page, "savedImage", "ready");
  await fixture(page, "holdUpload");
  await page.locator('input[type="file"]').setInputFiles(image("first.png"));
  const preview = page.locator(".composer-image-preview").last();
  await preview.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Image preview" });
  await expect(dialog.locator("img")).toHaveJSProperty("naturalWidth", 48);
  await fixture(page, "resolveUpload");
  await expect(page.locator(".composer-image-overlay")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Previous image", exact: true }).click();
  await dialog.getByRole("button", { name: "Next image", exact: true }).click();
  await capture(page, "upload-preview");
  await expect(dialog.locator("img")).toHaveJSProperty("naturalWidth", 48);
  await page.keyboard.press("Escape");
  await expect(preview).toBeFocused();
});

test("selecting an attachment returns focus to message entry", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Attach images", exact: true }).focus();
  await page.locator('input[type="file"]').setInputFiles(image("first.png"));
  await capture(page, "attach-focus");
  await expect(page.getByRole("textbox", { name: "Message Harness" })).toBeFocused();
});

test("a dropped image with absent browser MIME metadata uses its supported extension", async ({ page }) => {
  await open(page);
  await page.locator(".composer").evaluate(element => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg=="), c => c.charCodeAt(0))], "drawing.PNG"));
    element.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true }));
  });
  await capture(page, "absent-mime");
  await expect.poll(() => fixture(page, "uploads")).toEqual([{ filename: "drawing.PNG", mimeType: "image/png" }]);
  await expect(page.getByLabel("Notifications")).toBeEmpty();
});

test("pasting an unsupported file provides feedback", async ({ page }) => {
  await open(page);
  await page.getByRole("textbox").evaluate(element => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["notes"], "notes.txt", { type: "text/plain" }));
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
  });
  await capture(page, "unsupported-paste");
  await expect(page.getByLabel("Notifications")).toContainText("Unsupported file type: notes.txt");
});

for (const kind of ["missing", "broken"] as const) {
  test(`a ${kind} queue attachment exposes a named retry instead of a broken thumbnail`, async ({ page }) => {
    await open(page);
    await fixture(page, "savedImage", kind, true);
    await expect(page.locator(".pending-image-thumb")).toBeVisible();
    await expect.poll(() => fixture(page, "readsPending")).toBe(false);
    await capture(page, `queue-${kind}`);
    const retry = page.getByRole("button", { name: `Retry ${kind}.png`, exact: true });
    await expect(retry).toBeVisible();
    await expect(retry.locator("img")).toHaveCount(0);
    if (kind === "missing") await fixture(page, "makeReadAvailable");
    else await page.route("**/does-not-exist.png", route => route.fulfill({ contentType: "image/png", body: image("first.png").buffer }));
    await retry.click();
    await expect(page.locator(".pending-image-thumb img")).toHaveJSProperty("naturalWidth", 48);
  });
}

test("a corrupt saved draft image is named and blocks sending until removed", async ({ page }) => {
  await open(page);
  await fixture(page, "savedImage", "broken");
  await page.locator(".composer-image-item").waitFor();
  await capture(page, "draft-broken");
  await expect(page.locator(".attachment-status")).toContainText("An attached image could not be loaded");
  await expect(page.getByRole("button", { name: "broken.png is unavailable", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Send message", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Remove broken.png", exact: true }).click();
  await page.getByRole("textbox").fill("Continue without the image");
  await expect(page.getByRole("button", { name: "Send message", exact: true })).toBeEnabled();
});

test("an open saved image preview shows loading then a failed read", async ({ page }) => {
  await open(page);
  await fixture(page, "holdReads");
  await fixture(page, "savedImage", "missing", true);
  await page.locator(".pending-image-thumb").click();
  const dialog = page.getByRole("dialog", { name: "Image preview" });
  await expect(dialog.getByRole("status")).toHaveText("Loading image…");
  await fixture(page, "resolveReads");
  await expect.poll(() => fixture(page, "readsPending")).toBe(false);
  await capture(page, "preview-missing");
  await expect(dialog.getByRole("status")).toHaveText("Image could not be loaded");
});

test("modified arrow shortcuts do not change the preview image", async ({ page }) => {
  await open(page, "lightbox");
  await page.getByRole("button", { name: "Preview images" }).click();
  await page.keyboard.press("Control+ArrowRight");
  await capture(page, "modified-arrow");
  await expect(page.getByRole("dialog").locator("img")).toHaveAttribute("alt", "first.png");
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("dialog").locator("img")).toHaveAttribute("alt", "second.png");
});

test("touch attachment removal has a target that can be tapped separately from preview", async ({ browser, baseURL, auth }) => {
  const context = await browser.newContext({ baseURL, storageState: auth, hasTouch: true, viewport: { width: 320, height: 480 } });
  const page = await context.newPage();
  await open(page);
  await fixture(page, "savedImage", "ready");
  const remove = page.getByRole("button", { name: "Remove ready.png", exact: true });
  const box = (await remove.boundingBox())!;
  await capture(page, "touch-target");
  expect(box.width).toBeGreaterThanOrEqual(24);
  expect(box.height).toBeGreaterThanOrEqual(24);
  await remove.tap();
  await expect(page.locator(".composer-image-item")).toHaveCount(0);
  await context.close();
});

test("file drag feedback clears when leaving with protected transfer metadata", async ({ page }) => {
  await open(page);
  await page.locator(".composer").evaluate(element => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["image"], "image.png", { type: "image/png" }));
    element.dispatchEvent(new DragEvent("dragenter", { dataTransfer: transfer, bubbles: true, cancelable: true }));
    element.dispatchEvent(new DragEvent("dragleave", { dataTransfer: new DataTransfer(), bubbles: true }));
  });
  await capture(page, "drag-leave");
  await expect(page.locator(".composer")).not.toHaveClass(/is-drag-over/);
});

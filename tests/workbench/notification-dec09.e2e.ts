import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "./fixtures.ts";

test.use({ webServerFromWorkspaceRoot: true, viewport: { width: 420, height: 430 } });

async function mount(page: Page) {
  await page.route("**/notification-dec09", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }));
  await page.goto("/notification-dec09");
  await page.evaluate(() => import("/tests/notification-dec09.fixture.ts"));
}
async function capture(page: Page, name: string) {
  const dir = process.env.NOTIFICATION_DEC09_CAPTURE;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}.png`, animations: "disabled" });
}
async function inputNotification(page: Page, id = "build", message = "Build interrupted", description = "", label = "Retry") {
  await page.evaluate(async ({ id, message, description, label }) => (await import("/tests/notification-dec09.fixture.ts")).addInputNotification(id, message, description, label), { id, message, description, label });
}

test("Escape clears queued notifications without revealing older toasts", async ({ page }) => {
  await mount(page);
  await page.evaluate(async () => {
    const fixture = await import("/tests/notification-dec09.fixture.ts");
    for (let i = 1; i <= 4; i++) fixture.show({ message: `Workspace update ${i}`, severity: "info", actions: [], durationMs: 0 });
  });
  await expect(page.locator(".ui-notification-toast")).toHaveCount(3);
  await page.keyboard.press("Escape");
  await capture(page, "queued-toast-escape");
  await expect(page.locator(".ui-notification-toast")).toHaveCount(0, { timeout: 1000 });
});

test("long confirmations start at the first instruction and keep actions visible", async ({ page }) => {
  await mount(page);
  await page.getByRole("button", { name: "Open long confirmation" }).press("Enter");
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
  await capture(page, "long-confirmation");
  expect(await dialog.evaluate(el => {
    const title = el.querySelector(".ui-notification-title")!.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    return title.top >= box.top;
  })).toBe(true);
  const action = (await dialog.getByRole("button", { name: "Cancel", exact: true }).boundingBox())!;
  const bounds = (await dialog.boundingBox())!;
  expect(action.y + action.height).toBeLessThanOrEqual(bounds.y + bounds.height);
});

test("an empty notification stack does not cover workspace controls", async ({ page }) => {
  await mount(page);
  const action = page.getByRole("button", { name: "Bottom workspace action" });
  const box = (await action.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await capture(page, "empty-stack-hit-target");
  await expect(page.getByRole("status")).toHaveText("Workspace action activated");
});

for (const part of ["message", "description"]) test(`chat notification ${part} preserves separate lines`, async ({ page }) => {
  await mount(page);
  await inputNotification(page, "build", part === "message" ? "Build interrupted\nCheck the output" : "Build interrupted", part === "description" ? "First step\nSecond step" : "");
  const text = page.locator(part === "message" ? ".notification-content > div:first-child" : ".notification-description");
  await capture(page, `chat-notification-${part}`);
  expect(await text.evaluate(el => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight))).toBeGreaterThanOrEqual(2);
});

test("a failed chat notification action restores keyboard focus for retry", async ({ page }) => {
  await mount(page);
  await inputNotification(page);
  const retry = page.getByRole("button", { name: "Retry", exact: true });
  await retry.press("Enter");
  await page.evaluate(async () => (await import("/tests/notification-dec09.fixture.ts")).failAction());
  await expect(page.getByRole("alert")).toHaveText("Connection interrupted. Try again.");
  await capture(page, "chat-notification-retry-focus");
  await expect(retry).toBeFocused({ timeout: 1000 });
});

test("dismissing a chat notification retains focus within the next notification", async ({ page }) => {
  await mount(page);
  await inputNotification(page);
  await inputNotification(page, "index", "Index interrupted");
  await page.getByRole("button", { name: "Dismiss notification" }).first().press("Enter");
  await capture(page, "chat-notification-dismiss-focus");
  await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeFocused({ timeout: 1000 });
});

test("dismissing the final chat notification restores its previous control", async ({ page }) => {
  await mount(page);
  await inputNotification(page);
  const composer = page.getByRole("textbox", { name: "Message composer" });
  await composer.focus();
  await page.getByRole("button", { name: "Dismiss notification" }).press("Enter");
  await capture(page, "chat-notification-return-focus");
  await expect(composer).toBeFocused({ timeout: 1000 });
});

for (const part of ["question", "description", "option"]) test(`Ask User ${part} preserves separate lines`, async ({ page }) => {
  await mount(page);
  await page.evaluate(async part => (await import("/tests/notification-dec09.fixture.ts")).ask([
    { id: "plan", question: part === "question" ? "Choose the deployment\nCheck the target first" : "Choose the deployment", options: [{ label: part === "option" ? "Staging\nRecommended" : "Staging", description: part === "description" ? "Run the tests\nDeploy to staging" : "Run the tests" }] },
  ]), part);
  const text = page.locator(part === "question" ? ".ask-user-prompt" : part === "option" ? ".ask-user-option-label" : ".ask-user-description");
  await capture(page, `ask-user-${part}`);
  expect(await text.evaluate(el => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight))).toBeGreaterThanOrEqual(2);
});

test("answering an agent question returns keyboard focus to the composer", async ({ page }) => {
  await mount(page);
  await page.evaluate(async () => (await import("/tests/notification-dec09.fixture.ts")).ask([{ id: "plan", question: "Choose the deployment", options: [{ label: "Staging" }] }]));
  const composer = page.getByRole("textbox", { name: "Message composer" });
  await composer.focus();
  await page.getByRole("radio", { name: "Staging", exact: true }).focus();
  await page.keyboard.press("Space");
  await page.getByRole("button", { name: "Submit answer", exact: true }).press("Enter");
  await expect(page.getByRole("form", { name: "Ask User" })).toHaveCount(0);
  await capture(page, "ask-user-submit-focus");
  await expect(composer).toBeFocused({ timeout: 1000 });
});

test("confirmation arrows move between actions without accepting them", async ({ page }) => {
  await mount(page);
  await page.evaluate(async () => (await import("/tests/notification-dec09.fixture.ts")).show({ message: "Confirm workspace update", severity: "warning", actions: ["Proceed"], modal: true }));
  const dialog = page.getByRole("alertdialog");
  const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
  await expect(cancel).toBeFocused();
  await cancel.press("ArrowRight");
  await capture(page, "modal-arrow-focus");
  await expect(dialog.getByRole("button", { name: "Proceed", exact: true })).toBeFocused({ timeout: 1000 });
});

test("modified Escape does not dismiss a confirmation", async ({ page }) => {
  await mount(page);
  await page.evaluate(async () => (await import("/tests/notification-dec09.fixture.ts")).show({ message: "Confirm workspace update", severity: "warning", actions: ["Proceed"], modal: true }));
  const dialog = page.getByRole("alertdialog");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).press("Shift+Escape");
  await capture(page, "modal-modified-escape");
  await expect(dialog).toBeVisible({ timeout: 1000 });
});

test("progress titles preserve separate status lines", async ({ page }) => {
  await mount(page);
  await page.evaluate(async () => (await import("/tests/notification-dec09.fixture.ts")).startProgress("Scan workspace\nChecking dependencies"));
  const title = page.locator(".extension-progress-heading [role=status] > div:first-child");
  await capture(page, "progress-title-lines");
  expect(await title.evaluate(el => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight))).toBeGreaterThanOrEqual(2);
});

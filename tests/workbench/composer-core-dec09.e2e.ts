import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "./fixtures.ts";

const evidence = process.env.COMPOSER_CORE_EVIDENCE;
async function capture(page: Page, name: string) {
  if (!evidence) return;
  mkdirSync(evidence, { recursive: true });
  await page.screenshot({ path: `${evidence}/${name}.png` });
}
async function fixture(page: Page, method: keyof typeof import("../../apps/web/tests/composer-core-dec09.fixture.ts")) {
  return page.evaluate(async method => (await import("/tests/composer-core-dec09.fixture.ts"))[method](), method);
}
async function open(page: Page) {
  await page.goto("/tests/composer-core-dec09.fixture.html", { waitUntil: "domcontentloaded" });
  const input = page.getByRole("textbox", { name: "Message Harness", exact: true });
  await expect(input).toBeVisible();
  return input;
}

test("sending preserves pasted indentation and markdown trailing whitespace", async ({ page }) => {
  const input = await open(page);
  const text = "    indented code  \nnext line  \n";
  await input.fill(text);
  await input.press("Enter");
  await capture(page, "send-whitespace");
  expect((await fixture(page, "state") as { sent: string[] }).sent).toEqual([text]);
});

test("prompt recall preserves the exact original multiline text", async ({ page }) => {
  const input = await open(page);
  await fixture(page, "addHistory");
  await input.press("ArrowUp");
  await capture(page, "history-whitespace");
  await expect(input).toHaveValue("    keep indentation  \nlast line  ");
});

for (const action of ["Enter", "ArrowUp", "Escape"] as const) {
  test(`IME keyCode 229 ${action} leaves composer state unchanged`, async ({ page }) => {
    const input = await open(page);
    await fixture(page, "addPlainHistory");
    await input.fill(action === "Escape" ? "/" : "composing");
    await input.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(0, 0));
    await input.dispatchEvent("keydown", { key: action, keyCode: 229 });
    await capture(page, `ime-${action.toLowerCase()}`);
    await expect(input).toHaveValue(action === "Escape" ? "/" : "composing");
    if (action === "Escape") await expect(page.getByRole("listbox", { name: "Slash commands" })).toBeVisible();
    expect((await fixture(page, "state") as { sent: string[] }).sent).toEqual([]);
  });
}

test("a composing lifecycle protects Enter when the browser omits isComposing", async ({ page }) => {
  const input = await open(page);
  await input.fill("candidate text");
  await input.dispatchEvent("compositionstart");
  await input.dispatchEvent("keydown", { key: "Enter", isComposing: false });
  await capture(page, "composition-lifecycle");
  expect((await fixture(page, "state") as { sent: string[] }).sent).toEqual([]);
});

test("a composing lifecycle also protects form submit", async ({ page }) => {
  const input = await open(page);
  await input.fill("candidate text");
  await input.dispatchEvent("compositionstart");
  await page.locator("form.composer").dispatchEvent("submit");
  await capture(page, "composition-submit");
  expect((await fixture(page, "state") as { sent: string[] }).sent).toEqual([]);
});

test("an already handled Enter does not also send the draft", async ({ page }) => {
  const input = await open(page);
  await input.fill("Keep this draft");
  await input.evaluate(element => element.addEventListener("keydown", event => event.preventDefault(), { capture: true }));
  await input.press("Enter");
  await capture(page, "handled-enter");
  await expect(input).toHaveValue("Keep this draft");
});

test("a repeated Enter does not execute a slash suggestion", async ({ page }) => {
  const input = await open(page);
  await input.fill("/instant");
  await input.dispatchEvent("keydown", { key: "Enter", repeat: true });
  await capture(page, "repeated-slash-enter");
  expect((await fixture(page, "state") as { executions: number }).executions).toBe(0);
  await expect(input).toHaveValue("/instant");
});

test("a newline closes slash suggestions just like other argument whitespace", async ({ page }) => {
  const input = await open(page);
  await input.fill("/needs-args");
  await input.press("Shift+Enter");
  await capture(page, "slash-newline");
  await expect(input).toHaveValue("/needs-args\n");
  await expect(page.getByRole("listbox", { name: "Slash commands" })).toHaveCount(0);
});

test("background draft updates do not open slash suggestions", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Outside composer" }).focus();
  await fixture(page, "setSlashDraft");
  await capture(page, "background-slash-draft");
  await expect(page.getByRole("listbox", { name: "Slash commands" })).toHaveCount(0);
});

test("completing a slash command from an old session does not submit in the current session", async ({ page }) => {
  const input = await open(page);
  await input.fill("/deferred");
  await input.press("Enter");
  await fixture(page, "switchSession");
  await fixture(page, "resolveCommand");
  await capture(page, "old-session-command");
  expect((await fixture(page, "state") as { submissions: number }).submissions).toBe(0);
});

test("Up moves through wrapped draft lines before recalling history", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const input = await open(page);
  await fixture(page, "addPlainHistory");
  const text = "A long draft wraps across several visual lines and must keep normal caret navigation while the user is editing text";
  await input.fill(text);
  await input.press("ArrowUp");
  await capture(page, "wrapped-caret");
  expect(await input.evaluate((element: HTMLTextAreaElement) => element.selectionStart)).toBeGreaterThan(0);
  await expect(input).toHaveValue(text);
});

test("Down finishes the recalled last line before restoring the saved draft", async ({ page }) => {
  const input = await open(page);
  await fixture(page, "addHistory");
  await input.press("ArrowUp");
  const recalled = await input.inputValue();
  await input.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(element.value.length - 3, element.value.length - 3));
  await input.press("ArrowDown");
  await capture(page, "history-down-caret");
  await expect(input).toHaveValue(recalled);
});

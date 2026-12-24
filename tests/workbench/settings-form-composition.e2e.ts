import { expect, test, waitForWorkbench, type Locator, type Page } from "./fixtures.ts";

async function openCategory(page: Page, category: string) {
  await page.goto("/");
  await waitForWorkbench(page);
  await page.getByRole("button", { name: "Manage", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: category, exact: true }).click();
}

async function confirmComposition(page: Page, input: Locator) {
  const originalValue = await input.inputValue();
  await input.focus();
  await page.evaluate(() => {
    const state = window as typeof window & { formSubmissions: number; compositionEnds: number };
    state.formSubmissions = 0;
    state.compositionEnds = 0;
    document.addEventListener("compositionend", () => state.compositionEnds++);
    document.addEventListener("submit", () => state.formSubmissions++, { capture: true });
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", { text: "\u4e2d\u6587", selectionStart: 2, selectionEnd: 2 });
  await page.keyboard.press("Enter");
  return {
    cdp,
    originalValue,
    submissions: await page.evaluate(() => (window as typeof window & { formSubmissions: number }).formSubmissions),
  };
}

async function capture(page: Page, name: string) {
  if (process.env.FORM_COMPOSITION_SCREENSHOT_DIR) {
    await page.screenshot({ path: `${process.env.FORM_COMPOSITION_SCREENSHOT_DIR}/${name}.png`, animations: "disabled" });
  }
}

test("confirming IME text keeps the MCP configuration draft", async ({ page }) => {
  await openCategory(page, "MCP Servers");
  await page.getByRole("button", { name: "Add Server", exact: true }).click();
  const form = page.locator(".mcp-form");
  const name = form.getByRole("textbox", { name: "Name", exact: true });
  await name.fill(`MCP composition ${Date.now()} `);
  await form.getByRole("textbox", { name: "Command", exact: true }).fill("node");
  await form.getByRole("switch", { name: "Enabled", exact: true }).click();
  const { cdp, originalValue, submissions } = await confirmComposition(page, name);
  if (submissions) await expect(form).toHaveCount(0);
  await capture(page, "mcp");
  expect(submissions).toBe(0);
  await expect(name).toBeFocused();
  await expect(name).toHaveValue(/\u4e2d\u6587$/);

  await cdp.send("Input.insertText", { text: "\u4e2d\u6587" });
  await expect(name).toHaveValue(`${originalValue}\u4e2d\u6587`);
  expect(await page.evaluate(() => (window as typeof window & { compositionEnds: number }).compositionEnds)).toBe(1);
  await page.keyboard.press("Enter");
  await expect(form).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add Server", exact: true })).toBeVisible();
});

test("confirming IME text keeps the ACP configuration draft", async ({ page }) => {
  await openCategory(page, "ACP Agents");
  await page.getByRole("button", { name: "Add Agent", exact: true }).click();
  const form = page.locator(".acp-form");
  await form.getByRole("textbox", { name: "Identifier", exact: true }).fill(`ime-acp-${Date.now()}`);
  const name = form.getByRole("textbox", { name: "Name", exact: true });
  await name.fill("ACP composition ");
  await form.getByRole("textbox", { name: "Command", exact: true }).fill("node");
  const { cdp, originalValue, submissions } = await confirmComposition(page, name);
  if (submissions) await expect(form).toHaveCount(0);
  await capture(page, "acp");
  expect(submissions).toBe(0);
  await expect(name).toBeFocused();
  await expect(name).toHaveValue(/\u4e2d\u6587$/);

  await cdp.send("Input.insertText", { text: "\u4e2d\u6587" });
  await expect(name).toHaveValue(`${originalValue}\u4e2d\u6587`);
  expect(await page.evaluate(() => (window as typeof window & { compositionEnds: number }).compositionEnds)).toBe(1);
  await page.keyboard.press("Enter");
  await expect(form).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add Agent", exact: true })).toBeVisible();
});

test("confirming IME text keeps the Provider configuration draft", async ({ page }) => {
  await openCategory(page, "Model Providers");
  await page.getByRole("button", { name: "Add Provider", exact: true }).click();
  const form = page.locator(".provider-form");
  await form.locator("summary").filter({ hasText: "Advanced" }).click();
  await form.getByRole("checkbox", { name: "Auto-load model catalog", exact: true }).uncheck();
  await form.getByRole("textbox", { name: "API base URL", exact: true }).fill("http://127.0.0.1:9/v1");
  const name = form.getByRole("textbox", { name: "Display name", exact: true });
  await name.fill("Provider composition ");
  const { cdp, originalValue, submissions } = await confirmComposition(page, name);
  if (submissions) await expect(form).toHaveCount(0);
  await capture(page, "provider");
  expect(submissions).toBe(0);
  await expect(name).toBeFocused();
  await expect(form).toBeVisible();

  await cdp.send("Input.insertText", { text: "\u4e2d\u6587" });
  await expect(name).toHaveValue(`${originalValue}\u4e2d\u6587`);
  expect(await page.evaluate(() => (window as typeof window & { compositionEnds: number }).compositionEnds)).toBe(1);
  await page.keyboard.press("Enter");
  await expect(form).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add Provider", exact: true })).toBeVisible();
});

import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "./fixtures.ts";

async function mount(page: Page, initialOpen = false) {
  await page.route("**/ux100-overlays", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><button id="return">Return target</button><div id="app"></div>' }));
  await page.goto("/ux100-overlays");
  await page.getByRole("button", { name: "Return target" }).focus();
  await page.evaluate(async initialOpen => (await import("/tests/ux100-overlays.fixture.ts")).mount(initialOpen), initialOpen);
}
async function capture(page: Page, issue: string) {
  if (!process.env.OVERLAY_CAPTURE) return;
  mkdirSync(process.env.OVERLAY_CAPTURE, { recursive: true });
  await page.screenshot({ path: `${process.env.OVERLAY_CAPTURE}/${issue}.png` });
}

test("prechecked quick pick separators never enter selection counts or results", async ({ page }) => {
  await mount(page);
  await page.evaluate(async () => (await import("/tests/ux100-overlays.fixture.ts")).showMultiple());
  await expect(page.getByRole("dialog")).toBeVisible();
  await capture(page, "picked-separator");
  await expect(page.locator(".quick-input-count")).toHaveText("1 Selected");
  await page.getByRole("button", { name: "OK", exact: true }).click();
  expect(await page.evaluate(async () => (await import("/tests/ux100-overlays.fixture.ts")).selectionResult())).toEqual([{ label: "Alpha", picked: true }]);
});

test("editing a rejected input clears validation for the old value", async ({ page }) => {
  await mount(page);
  await page.evaluate(async () => (await import("/tests/ux100-overlays.fixture.ts")).showValidated());
  const field = page.getByRole("textbox", { name: "Validated input" });
  await field.press("Enter");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await field.fill("good");
  await capture(page, "stale-validation");
  await expect(field).not.toHaveAttribute("aria-invalid");
  await expect(page.getByRole("status")).not.toHaveText("Rejected: bad");
});

test("Enter accepts a multi pick while an item checkbox has keyboard focus", async ({ page }) => {
  await mount(page);
  await page.evaluate(async () => (await import("/tests/ux100-overlays.fixture.ts")).showMultiple());
  const checkbox = page.getByRole("checkbox", { name: "Beta", exact: true });
  await checkbox.focus();
  await checkbox.press("Space");
  await checkbox.press("Enter");
  await capture(page, "checkbox-enter");
  await expect(page.getByRole("dialog")).toBeHidden();
  expect(await page.evaluate(async () => (await import("/tests/ux100-overlays.fixture.ts")).selectionResult())).toEqual(expect.arrayContaining([{ label: "Beta" }]));
});

test("a palette mounted open returns focus to the original control on Escape", async ({ page }) => {
  await mount(page, true);
  await expect(page.getByRole("combobox")).toBeFocused();
  await page.keyboard.press("Escape");
  await capture(page, "initial-palette-focus");
  await expect(page.getByRole("button", { name: "Return target" })).toBeFocused();
});

test("retained palette selection stays visible when live commands move it down", async ({ page }) => {
  await mount(page);
  await page.getByRole("button", { name: "Open palette", exact: true }).click();
  const selected = page.getByRole("option", { name: "Candidate 01", exact: true });
  await expect(selected).toHaveAttribute("aria-selected", "true");
  await page.evaluate(async () => (await import("/tests/ux100-overlays.fixture.ts")).prependCommands());
  await expect(page.getByRole("option")).toHaveCount(80);
  await capture(page, "palette-selection-reveal");
  await expect(selected).toBeInViewport();
});


test("confirming the same input retries a completed asynchronous validator", async ({ page }) => {
  await mount(page);
  await page.evaluate(async () => (await import("/tests/ux100-overlays.fixture.ts")).showRetryValidation());
  const field = page.getByRole("textbox", { name: "Retry validation" });
  await field.press("Enter");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await field.press("Enter");
  await capture(page, "validation-retry");
  await expect(page.getByRole("dialog")).toBeHidden();
});

test("a quick input becomes keyboard ready when its controller enables it", async ({ page }) => {
  await mount(page);
  await page.evaluate(async () => (await import("/tests/ux100-overlays.fixture.ts")).showDisabledInput());
  const field = page.getByRole("textbox", { name: "Disabled input" });
  await expect(field).toBeDisabled();
  await page.evaluate(async () => (await import("/tests/ux100-overlays.fixture.ts")).enableInput());
  await expect(field).toBeEnabled();
  await capture(page, "reenabled-input-focus");
  await expect(field).toBeFocused();
});

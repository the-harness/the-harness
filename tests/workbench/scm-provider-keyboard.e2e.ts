import { expect, test, waitForWorkbench } from "./fixtures.ts";

test("SCM provider actions are reachable and restore focus from the keyboard", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" }); await waitForWorkbench(page);
  await page.evaluate(async () => (await import("/tests/scm-provider-keyboard.fixture.ts")).installScm());
  const header = page.locator(".scm-header");
  await page.getByRole("textbox", { name: "Commit message for Audit Repository", exact: true }).focus();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("button", { name: "More Actions", exact: true })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  if (process.env.HARNESS_EVIDENCE_DIR) await page.screenshot({ path: `${process.env.HARNESS_EVIDENCE_DIR}/scm-provider-keyboard.png`, animations: "disabled" });
  await expect(header).toBeFocused();
  await header.press("Shift+F10");
  await expect(page.getByRole("menuitem", { name: "Submit Message", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(header).toBeFocused();
});


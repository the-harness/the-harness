import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "../../../tests/workbench/component-fixtures.ts";

for (const stage of ["init", "create"]) {
  test(`conversation ${stage} failure is visible and the Welcome action can retry`, async ({ page }) => {
    await page.goto(`/tests/mount.html?entry=/tests/session-creation-feedback.fixture.ts&stage=${stage}`);
    const start = page.getByRole("button", { name: "New conversation", exact: true });
    await start.click();
    await expect(page.getByRole("textbox", { name: "Message Harness" })).toBeVisible();
    await page.evaluate(async () => {
      (window as any).welcomeCreateFailure.fail();
      await new Promise(requestAnimationFrame);
    });
    await expect(page.getByRole("heading", { name: "Welcome to Harness" })).toBeVisible();
    const evidence = process.env.HARNESS_SESSION_CREATION_EVIDENCE;
    if (evidence) {
      await mkdir(evidence, { recursive: true });
      await page.screenshot({ path: join(evidence, `${stage}.png`), animations: "disabled" });
    }
    await expect(page.getByText("Could not create conversation", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Expand notification", exact: true }).click();
    await expect(page.getByText("Conversation storage is temporarily unavailable", { exact: true })).toBeVisible();
    await start.click();
    await expect(page.getByRole("textbox", { name: "Message Harness" })).toBeVisible();
    await expect.poll(() => page.evaluate(() => (window as any).welcomeCreateFailure.snapshot().attempts)).toBe(2);
  });
}

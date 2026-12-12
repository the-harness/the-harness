import { expect, test, waitForWorkbench } from "./fixtures.ts";

test("SCM provider menu disables submission of read-only commit inputs", async ({ page }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  await page.evaluate(async () => (await import("/tests/scm-context-menus.fixture.ts")).installReadonlyInput());
  const provider = page.locator(".scm-provider").filter({ hasText: "Readonly Repository" });
  await expect(provider.getByRole("textbox")).toHaveJSProperty("readOnly", true);
  await provider.locator(".scm-header").click({ button: "right" });
  const submit = page.getByRole("menuitem", { name: "Submit Message", exact: true });
  await expect(submit).toBeVisible();
  if (process.env.HARNESS_EVIDENCE_DIR) await page.screenshot({ path: process.env.HARNESS_EVIDENCE_DIR + "/scm-readonly.png" });
  await expect(submit).toHaveAttribute("aria-disabled", "true");
});

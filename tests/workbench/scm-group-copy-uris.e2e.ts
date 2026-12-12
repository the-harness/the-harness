import { expect, test, waitForWorkbench } from "./fixtures.ts";

test("SCM group copying preserves non-file URI authority and query", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  await waitForWorkbench(page);
  await page.evaluate(async () => (await import("/tests/scm-copy-uris.fixture.ts")).install());
  const group = page.getByRole("button", { name: "Remote Changes 1", exact: true });
  await group.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Copy Paths", exact: true }).click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  const input = page.getByRole("textbox", { name: "Commit message for Remote Repository", exact: true });
  await input.focus();
  await input.press("ControlOrMeta+V");
  await expect(input).toHaveValue(copied);
  if (process.env.HARNESS_EVIDENCE_DIR) await page.screenshot({ path: `${process.env.HARNESS_EVIDENCE_DIR}/scm-copy-uri.png`, animations: "disabled" });
  expect(copied).toBe("vscode-remote://ssh-remote+dev/project/main.ts?revision=HEAD");
});

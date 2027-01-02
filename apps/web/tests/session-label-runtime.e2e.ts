import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, waitForWorkbench } from "../../../tests/workbench/fixtures.ts";

test("new conversations remain visible when the sidechat label hook reads their digest", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/");
  await waitForWorkbench(page);
  try {
    await page.getByRole("button", { name: "Open command palette", exact: true }).press("ControlOrMeta+n");
    const composer = page.getByRole("textbox", { name: "Message Harness", exact: true });
    await expect(composer).toBeVisible();
    await composer.fill("Session label check");
    await composer.press("Enter");
    await expect(page.getByRole("region", { name: "Messages", exact: true }))
      .toContainText("Processed: Session label check");
    await page.getByRole("button", { name: "Stop response", exact: true }).click();
    await composer.fill("/title Labelled session");
    await composer.press("Enter");
    await expect(page.getByRole("treeitem", { name: /^Labelled session,/ })).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    const directory = process.env.HARNESS_UX_EVIDENCE;
    if (directory) {
      mkdirSync(directory, { recursive: true });
      await page.screenshot({ path: join(directory, "session-label-runtime.png"), animations: "disabled" });
    }
  }
});

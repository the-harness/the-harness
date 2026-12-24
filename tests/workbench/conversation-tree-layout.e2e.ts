import { mkdir } from "node:fs/promises";
import { captureBrowserErrors } from "../helpers/browser-errors.ts";
import { expect, test } from "./fixtures.ts";

test("workspace rows stay aligned when the first conversation is created and the last is removed", async ({ page }, testInfo) => {
  const browserErrors = await captureBrowserErrors(page);
  const folders = [testInfo.outputPath("first-workspace"), testInfo.outputPath("second-workspace")];
  await Promise.all(folders.map((folder) => mkdir(folder, { recursive: true })));
  await page.goto("/");
  const tree = page.getByRole("tree", { name: "Sessions", exact: true });
  await expect(page.getByRole("toolbar", { name: "Sessions actions" }).getByRole("button", { name: "Create workspace", exact: true })).toBeVisible();
  const workspaces = await page.evaluate(async (folders) => {
    const fixture = await import("/tests/workbench-workspace.fixture.ts");
    return folders.map((folder) => fixture.createFileWorkspace(folder));
  }, folders);

  try {
    const workspace = tree.locator(`[data-id="workspace:${workspaces[0]!.workspaceId}"]`);
    const rows = tree.locator(workspaces.map(({ workspaceId }) => `[data-id="workspace:${workspaceId}"]`).join(", "));
    await expect(rows).toHaveCount(workspaces.length);
    await expect(workspace.locator(".vc-twistie-icon")).toHaveCount(1);
    const positions = () => rows.evaluateAll((rows) => rows.map((row) => ({
      id: row.getAttribute("data-id"),
      icon: row.querySelector(".vc-tree-node-icon")!.getBoundingClientRect().x,
      label: row.querySelector(".vc-tree-label")!.getBoundingClientRect().x,
      twistie: row.querySelector(".vc-twistie-icon")!.getBoundingClientRect().x,
    })));
    const empty = await positions();
    await tree.locator(`[data-id="new-session:${workspaces[0]!.workspaceId}"]`).click();
    await expect(page.getByRole("textbox", { name: "Message Harness", exact: true })).toBeFocused();
    await page.evaluate(async () =>
      (await import("/tests/workbench-workspace.fixture.ts")).persistActiveSession({ send: false }),
    );
    const conversation = tree.locator('[aria-level="2"][aria-selected="true"]');
    await expect(conversation).toBeVisible();
    await expect(workspace).toHaveAttribute("aria-expanded", "true");
    await expect.poll(positions).toEqual(empty);

    await workspace.locator(".vc-tree-twistie").click();
    await expect(conversation).toHaveCount(0);
    await expect.poll(positions).toEqual(empty);
    await workspace.locator(".vc-tree-twistie").click();
    await expect(conversation).toBeVisible();

    await conversation.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete conversation…", exact: true }).click();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(conversation).toHaveCount(0);
    await expect(workspace.locator(".vc-twistie-icon")).toHaveCount(1);
    await expect.poll(positions).toEqual(empty);
  } finally {
    await page.evaluate(async (workspaces) => {
      const fixture = await import("/tests/workbench-workspace.fixture.ts");
      for (const workspace of workspaces.reverse()) fixture.removeFileWorkspace(workspace);
    }, workspaces);
  }
  expect(await browserErrors()).toEqual([]);
});

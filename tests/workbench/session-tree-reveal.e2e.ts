import { mkdir } from "node:fs/promises";
import { expect, test } from "./fixtures.ts";

test("a new conversation below the rendered tree rows is revealed and selected", async ({
  page,
}, testInfo) => {
  const root = testInfo.outputPath("reveal-workspace");
  await mkdir(root, { recursive: true });
  await page.setViewportSize({ width: 1440, height: 420 });
  await page.goto("/");
  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  await expect(page.getByRole("region", { name: "Conversations", exact: true })).toBeVisible();
  const fixture = "/tests/workbench-workspace.fixture.ts";
  const sessions = await page.evaluate(
    async (fixture) => (await import(fixture)).createSessions(30),
    fixture,
  );
  await expect(tree.getByRole("treeitem").first()).toBeVisible();
  const workspace = await page.evaluate(
    async ({ fixture, root }) => (await import(fixture)).createFileWorkspace(root),
    { fixture, root },
  );
  try {
    await page
      .getByRole("button", { name: "Open command palette", exact: true })
      .press("ControlOrMeta+n");
    await page.evaluate(async () =>
      (await import("/tests/workbench-workspace.fixture.ts")).persistActiveSession(),
    );
    const row = tree.getByRole("treeitem", { name: /^New conversation\b/, selected: true });
    await expect(row).toBeInViewport();
    await expect(tree.locator(`[data-id="workspace:${workspace.workspaceId}"]`)).toBeVisible();
  } finally {
    await page.evaluate(
      async ({ fixture, workspace, sessions }) => {
        const module = await import(fixture);
        module.removeFileWorkspace(workspace);
        module.removeSessions(sessions);
      },
      { fixture, workspace, sessions },
    );
  }
});

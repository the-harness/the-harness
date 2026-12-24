import { mkdir } from "node:fs/promises";
import { expect, test } from "./fixtures.ts";

test("clicking a sticky workspace reveals it without opening workspace settings", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 420 });
  await page.goto("/");
  const tree = page.getByRole("tree", { name: "Sessions", exact: true });
  await expect(tree).toBeVisible();
  const sessions = await page.evaluate(async () => {
    const fixture = await import("/tests/workbench-workspace.fixture.ts");
    fixture.openWelcome();
    return fixture.createSessions(20);
  });
  try {
    await tree.press("End");
    const scratch = tree.getByRole("treeitem", { name: /^Scratch\b/ });
    await expect(scratch).toHaveClass(/sticky/);
    await scratch.locator(".vc-tree-label").click();
    await expect(scratch).not.toHaveClass(/sticky/);
    await expect(scratch).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tab", { name: "Welcome", exact: true })).toHaveAttribute("aria-selected", "true");
  } finally {
    await page.evaluate(async ids => (await import("/tests/workbench-workspace.fixture.ts")).removeSessions(ids), sessions);
  }
});

test("a new conversation below the rendered tree rows is revealed and selected", async ({
  page,
}, testInfo) => {
  const root = testInfo.outputPath("reveal-workspace");
  await mkdir(root, { recursive: true });
  await page.setViewportSize({ width: 1440, height: 420 });
  await page.goto("/");
  const tree = page.getByRole("tree", { name: "Sessions", exact: true });
  await expect(page.getByRole("region", { name: "Sessions", exact: true })).toBeVisible();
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
    await page.evaluate(async ({ fixture, workspace }) => {
      const module = await import(fixture);
      module.activateWorkspace(workspace.workspaceId);
      await module.createPersistedSession({ send: false });
    }, { fixture, workspace });
    const row = tree.getByRole("treeitem", { name: /^New conversation\b/, selected: true });
    await expect(row).toBeInViewport({ ratio: 1 });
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

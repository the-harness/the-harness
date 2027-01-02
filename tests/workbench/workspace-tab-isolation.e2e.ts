import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, waitForWorkbench } from "./fixtures.ts";

test("non-primary tabs are isolated per workspace while the primary tab stays at slot 0", async ({
  page,
}, testInfo) => {
  const rootA = testInfo.outputPath("ws-alpha");
  const rootB = testInfo.outputPath("ws-beta");
  await mkdir(rootA, { recursive: true });
  await mkdir(rootB, { recursive: true });
  await writeFile(join(rootA, "alpha.txt"), "Alpha workspace file");
  await writeFile(join(rootB, "beta.txt"), "Beta workspace file");

  await page.goto("/");
  await waitForWorkbench(page);

  const created = await page.evaluate(
    async ({ rootA, rootB }) =>
      (await import("/tests/workbench-workspace.fixture.ts")).createWorkspaces([rootA, rootB]),
    { rootA, rootB },
  );

  try {
    const explorer = page.getByRole("tree", { name: "Explorer", exact: true });

    // Workspace A: open alpha.txt
    await explorer.getByRole("treeitem", { name: "alpha.txt", exact: true }).click();
    const alphaTab = page.getByRole("tab", { name: "alpha.txt", exact: true });
    await expect(alphaTab).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tabpanel", { name: "alpha.txt", exact: true }).locator(".view-lines")).toHaveText(
      "Alpha workspace file",
    );
    await expect(page.locator(".dv-tabs-container [role='tab']").first().locator("[data-primary-tab='true']")).toHaveCount(1);

    // Switch to Workspace B via Sessions panel
    await page.getByRole("tree", { name: "Conversations", exact: true })
      .getByRole("treeitem", { name: /Release fixture/ })
      .click();

    // Workspace B: alpha.txt is gone, primary tab auto-switched to Release fixture
    await expect(alphaTab).toHaveCount(0);
    await expect(page.getByRole("tab", { name: "Release fixture", exact: true })).toBeVisible();
    await expect(page.locator(".dv-tabs-container [role='tab']").first().locator("[data-primary-tab='true']")).toHaveCount(1);

    // Open beta.txt in Workspace B
    await explorer.getByRole("treeitem", { name: "beta.txt", exact: true }).click();
    const betaTab = page.getByRole("tab", { name: "beta.txt", exact: true });
    await expect(betaTab).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tabpanel", { name: "beta.txt", exact: true }).locator(".view-lines")).toHaveText(
      "Beta workspace file",
    );

    // Switch back to Workspace A
    await page.getByRole("tree", { name: "Conversations", exact: true })
      .getByRole("treeitem", { name: /Frontend fixture/ })
      .click();

    // Workspace A: beta.txt is gone, alpha.txt is restored and readable
    await expect(betaTab).toHaveCount(0);
    await expect(alphaTab).toBeVisible();
    await alphaTab.click();
    await expect(page.getByRole("tabpanel", { name: "alpha.txt", exact: true }).locator(".view-lines")).toHaveText(
      "Alpha workspace file",
    );
    await expect(page.locator(".dv-tabs-container [role='tab']").first().locator("[data-primary-tab='true']")).toHaveCount(1);

    // Switch back to Workspace B and verify beta.txt is still isolated & restored
    await page.getByRole("tree", { name: "Conversations", exact: true })
      .getByRole("treeitem", { name: /Release fixture/ })
      .click();
    await expect(alphaTab).toHaveCount(0);
    await expect(betaTab).toBeVisible();
    await betaTab.click();
    await expect(page.getByRole("tabpanel", { name: "beta.txt", exact: true }).locator(".view-lines")).toHaveText(
      "Beta workspace file",
    );

    // Reload preserves Workspace B's tabs (and does not leak Workspace A's tabs)
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
    await page.reload();
    await waitForWorkbench(page);
    await expect(betaTab).toBeVisible();
    await expect(alphaTab).toHaveCount(0);
    await betaTab.click();
    await expect(page.getByRole("tabpanel", { name: "beta.txt", exact: true }).locator(".view-lines")).toHaveText(
      "Beta workspace file",
    );
  } finally {
    await page.evaluate(
      async (ids) => (await import("/tests/workbench-workspace.fixture.ts")).removeWorkspaces(ids),
      created,
    );
  }

  // Removed workspaces clean up their persisted editor layout
  const leakedKeys = await page.evaluate(
    ({ frontend, release }) =>
      Object.keys(localStorage).filter(
        (key) => key.includes(`workspace:${frontend}:`) || key.includes(`workspace:${release}:`),
      ),
    created,
  );
  expect(leakedKeys).toEqual([]);
});

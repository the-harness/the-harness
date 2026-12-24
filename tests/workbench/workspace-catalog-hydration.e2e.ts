import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, waitForWorkbench } from "./fixtures.ts";

const alphaWorkspace = "Hydration Alpha";
const betaWorkspace = "Hydration Beta";
const title = "Beta conversation";

test("restoring a conversation initializes Files to its workspace in a fresh browser", async ({ page, browser }, testInfo) => {
  const alphaRoot = testInfo.outputPath("alpha");
  const betaRoot = testInfo.outputPath("beta");
  await Promise.all([mkdir(alphaRoot, { recursive: true }), mkdir(betaRoot, { recursive: true })]);
  await Promise.all([
    writeFile(join(alphaRoot, "alpha-notes.txt"), "Alpha notes\n"),
    writeFile(join(betaRoot, "beta-notes.txt"), "Beta notes\n"),
  ]);
  await page.goto("/");
  await waitForWorkbench(page);
  const alpha = await page.evaluate(
    async ({ name, root }) => (await import("/tests/workbench-workspace.fixture.ts")).createNamedWorkspace(name, root),
    { name: alphaWorkspace, root: alphaRoot },
  );
  await expect(page.getByRole("treeitem", { name: /^Hydration Alpha\b/ })).toBeVisible();
  const beta = await page.evaluate(
    async ({ name, root }) => (await import("/tests/workbench-workspace.fixture.ts")).createNamedWorkspace(name, root),
    { name: betaWorkspace, root: betaRoot },
  );
  await expect(page.getByRole("treeitem", { name: /^Hydration Beta\b/ })).toBeVisible();
  await page.evaluate(async ({ workspaceId, title }) => {
    const { launchSession } = await import("/tests/workbench-workspace.fixture.ts");
    launchSession({ workspaceId, title, prompt: "Workspace hydration check" });
  }, { workspaceId: beta, title });
  const composer = page.getByRole("textbox", { name: "Message Harness", exact: true });
  await expect(composer).toBeVisible();
  await composer.press("Enter");
  await expect(page.getByRole("region", { name: "Messages", exact: true }))
    .toContainText("Processed: Workspace hydration check");
  const { cookies } = await page.context().storageState();
  const originalUrl = new URL(page.url()).origin;
  const fresh = await browser.newPage({ storageState: { cookies, origins: [] }, viewport: { width: 1400, height: 900 } });
  try {
    await fresh.goto(originalUrl);
    await waitForWorkbench(fresh);
    await expect(fresh.locator(".workbench-tab[data-primary-tab=true]")).toHaveAttribute("title", title);
    const filesTitle = fresh.locator(".files-toolbar-title");
    await expect(filesTitle).toBeVisible();
    await expect(fresh.getByRole("treeitem", { name: /^Hydration Beta\b/ })).toBeVisible();
    if (process.env.HARNESS_WORKSPACE_HYDRATION_EVIDENCE) {
      await fresh.screenshot({ path: process.env.HARNESS_WORKSPACE_HYDRATION_EVIDENCE, animations: "disabled" });
    }
    await expect(filesTitle).toHaveText(betaWorkspace);
    await fresh.evaluate(async (id) => (await import("/tests/workbench-workspace.fixture.ts")).activateWorkspace(id), alpha);
    await expect(filesTitle).toHaveText(alphaWorkspace);
    await fresh.reload();
    await expect(fresh.locator(".workbench-tab[data-primary-tab=true]")).toHaveAttribute("title", title);
    await expect(filesTitle).toHaveText(alphaWorkspace);
  } finally {
    await fresh.close();
  }
});

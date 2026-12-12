import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "./fixtures.ts";

function workspaceName(page: Page, id: string) {
  return page.evaluate(
    async (id) => (await import("/tests/workspace-folder-edit.fixture.ts")).workspaceName(id),
    id,
  );
}

test("a remote workspace rename preserves an unfinished local name until blur", async ({
  page,
  playwright,
}, testInfo) => {
  const root = testInfo.outputPath("workspace");
  await mkdir(root, { recursive: true });
  await page.goto("/tests/workspace-folder-edit.fixture.html");
  const addWorkspace = () =>
    page.evaluate(
      async (root) =>
        (await import("/tests/workspace-folder-edit.fixture.ts")).createWorkspace([root]),
      root,
    );
  const id = await addWorkspace();
  const workspaceIds = [id];
  const peerBrowser = await playwright.chromium.launch();
  const peerContext = await peerBrowser.newContext({ storageState: await page.context().storageState() });
  const peer = await peerContext.newPage();

  try {
    await peer.goto("/tests/workspace-folder-edit.fixture.html");
    await expect.poll(() => workspaceName(peer, id)).toBe("Workspace folder editing");
    await peer.evaluate(
      async (id) => (await import("/tests/workspace-folder-edit.fixture.ts")).selectWorkspace(id),
      id,
    );
    const localName = page.getByRole("textbox", { name: "Workspace name" });
    const peerName = peer.getByRole("textbox", { name: "Workspace name" });
    const changePeerName = (name: string) =>
      peerName.evaluate((input, value) => {
        (input as HTMLInputElement).value = value;
        input.dispatchEvent(new InputEvent("input", { bubbles: true }));
      }, name);
    const validation = page.getByText("A workspace name must be provided.", { exact: true });
    await expect(peerName).toBeVisible();
    await page.bringToFront();
    await localName.fill("");
    await expect(validation).toBeVisible();
    await changePeerName("Name from another window");
    await expect.poll(() => workspaceName(page, id)).toBe("Name from another window");

    if (process.env.HARNESS_UX_EVIDENCE) await page.screenshot({
      path: `${process.env.HARNESS_UX_EVIDENCE}/peer-name-draft.png`,
    });

    await expect(localName).toBeFocused();
    await expect(localName).toHaveValue("");
    await expect(validation).toBeVisible();
    await localName.press("Tab");
    await expect(localName).toHaveValue("Name from another window");
    await expect(validation).toHaveCount(0);

    await changePeerName("Workspace folder editing");
    await expect(localName).toHaveValue("Workspace folder editing");
    await localName.fill("");
    await expect(validation).toBeVisible();
    const otherId = await addWorkspace();
    workspaceIds.push(otherId);
    expect(otherId).not.toBe(id);
    await expect(localName).toHaveValue("Workspace folder editing");
    await expect(validation).toHaveCount(0);
  } finally {
    await peerBrowser.close();
    await page.evaluate(async (ids) => {
      const { removeWorkspace } = await import("/tests/workspace-folder-edit.fixture.ts");
      for (const id of ids) removeWorkspace(id);
    }, workspaceIds);
  }
});

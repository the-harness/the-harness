import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "./fixtures.ts";

const fixture = "/tests/workspace-browse-focus-owner.fixture.ts";
const fixturePage = "/tests/workspace-browse-focus-owner.fixture.html";

test("Browse focuses the chosen folder after a peer adds another folder", async ({ page, context }) => {
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  await mkdir(artifacts, { recursive: true });
  const directory = await mkdtemp(join(artifacts, "workspace-browse-focus-"));
  await Promise.all(["picked-folder", "peer-folder"].map(name => mkdir(join(directory, name))));
  await page.goto(fixturePage);
  const id = await page.evaluate(async ({ fixture, directory }) =>
    (await import(fixture)).createWorkspace([directory]), { fixture, directory });
  const peer = await context.newPage();
  try {
    await peer.goto(fixturePage);
    await expect.poll(() => peer.evaluate(async ({ fixture, id }) =>
      (await import(fixture)).workspaceFolders(id), { fixture, id })).toEqual([directory]);
    await peer.evaluate(async ({ fixture, id }) => (await import(fixture)).selectWorkspace(id), { fixture, id });
    await page.getByRole("button", { name: "Add Folder…", exact: true }).click();
    const picker = page.getByRole("dialog", { name: "Add Folder to Workspace", exact: true });
    await expect(picker.getByRole("option", { name: "picked-folder", exact: true })).toBeVisible();

    await peer.getByRole("button", { name: "Add Folder…", exact: true }).click();
    const peerPicker = peer.getByRole("dialog", { name: "Add Folder to Workspace", exact: true });
    await peerPicker.getByRole("option", { name: "peer-folder", exact: true }).click();
    await peerPicker.getByRole("button", { name: "Select Folder", exact: true }).click();
    await expect(page.locator("[data-folder-key]").filter({ hasText: join(directory, "peer-folder") })).toBeVisible();

    await picker.getByRole("option", { name: "picked-folder", exact: true }).click();
    await picker.getByRole("button", { name: "Select Folder", exact: true }).click();
    const picked = page.getByRole("listitem").filter({ hasText: join(directory, "picked-folder") });
    const peerFolder = page.getByRole("listitem").filter({ hasText: join(directory, "peer-folder") });
    await expect(picked).toBeVisible();
    if (process.env.HARNESS_UX_EVIDENCE) await page.screenshot({
      path: `${process.env.HARNESS_UX_EVIDENCE}/browse-selected-folder.png`,
    });
    await expect(picked).toBeFocused();
    await page.keyboard.press("Delete");
    await expect(picked).toHaveCount(0);
    await expect(peerFolder).toBeVisible();
  } finally {
    await peer.close();
    await page.evaluate(async ({ fixture, id }) => (await import(fixture)).removeWorkspace(id), { fixture, id });
    await rm(directory, { recursive: true, force: true });
  }
});

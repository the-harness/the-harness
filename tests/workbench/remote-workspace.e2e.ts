import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

test("add remote workspace lists ssh/config hosts, writes new host to ssh/config, and picks multiple remote folders", async ({
  page,
}, testInfo) => {
  const root = testInfo.outputPath("remote-projects");
  const folderA = join(root, "repo-alpha");
  const folderB = join(root, "repo-beta");
  await mkdir(folderA, { recursive: true });
  await mkdir(folderB, { recursive: true });

  await page.goto("/tests/remote-workspace.fixture.html");
  const runPromise = page.evaluate(async () =>
    (await import("/tests/remote-workspace.fixture.ts")).runAddRemoteWorkspace(),
  );

  // 1. QuickPick lists existing ~/.ssh/config host and "+ Add New SSH Host..."
  const quickPick = page.getByRole("dialog", { name: "Add Remote Workspace" });
  await expect(quickPick.getByRole("option", { name: /existing-box/ })).toBeVisible();
  const addNewOption = quickPick.getByRole("option", { name: /\+ Add New SSH Host\.\.\./ });
  await expect(addNewOption).toBeVisible();
  await addNewOption.click();

  // 2. Enter new SSH connection command
  const cmdInput = page.getByRole("dialog", { name: "Add New SSH Host (1/2)" });
  const cmdTextbox = cmdInput.getByRole("textbox");
  await cmdTextbox.fill("ssh alice@newbox.internal -p 2222 -i ~/.ssh/id_test");
  await cmdTextbox.press("Enter");

  // 3. Enter Host alias to save in ~/.ssh/config
  const aliasInput = page.getByRole("dialog", { name: "Add New SSH Host (2/2)" });
  const aliasTextbox = aliasInput.getByRole("textbox");
  await expect(aliasTextbox).toHaveValue("newbox.internal");
  await aliasTextbox.fill("newbox");
  await aliasTextbox.press("Enter");

  // 4. Multi-select directory picker opens for the connected remote harness
  const pickerDialog = page.getByRole("dialog", { name: "Add Remote Workspace (newbox)" });
  await expect(pickerDialog).toBeVisible();

  const pathTextbox = pickerDialog.getByRole("combobox", { name: "Path", exact: true });
  await expect(pickerDialog.getByRole("listbox")).toHaveAttribute("aria-busy", "false");
  await pathTextbox.fill(`${root}/`);

  const optionA = pickerDialog.getByRole("option", { name: "repo-alpha", exact: true });
  const optionB = pickerDialog.getByRole("option", { name: "repo-beta", exact: true });
  await expect(optionA).toBeVisible();

  // First click on ".." selects it without navigating; second click while selected enters parent
  const parentOption = pickerDialog.getByRole("option", { name: "..", exact: true });
  await parentOption.click();
  await expect(optionA).toBeVisible();
  await parentOption.click();
  const remoteProjectsOption = pickerDialog.getByRole("option", { name: "remote-projects", exact: true });
  await expect(remoteProjectsOption).toBeVisible();
  // First click on directory selects it; second click while selected enters it
  await remoteProjectsOption.click();
  await expect(optionA).toHaveCount(0);
  await remoteProjectsOption.click();
  await expect(optionA).toBeVisible();

  await optionA.click();
  await pickerDialog.getByRole("button", { name: 'Add "repo-alpha"', exact: true }).click();
  await optionB.click();
  await pickerDialog.getByRole("button", { name: 'Add "repo-beta"', exact: true }).click();

  await pickerDialog.getByRole("button", { name: "Add Workspace (2)", exact: true }).click();
  await runPromise;

  const state = await page.evaluate(async () =>
    (await import("/tests/remote-workspace.fixture.ts")).getState(),
  );
  expect(state.configHosts).toContainEqual({
    alias: "newbox",
    hostName: "newbox.internal",
    user: "alice",
    port: 2222,
    identityFile: "~/.ssh/id_test",
  });
  expect(state.harnesses).toContainEqual({
    harnessId: "ssh-1",
    name: "newbox",
    kind: "ssh",
    location: "newbox",
    status: "connected",
  });
  expect(state.workspaces).toHaveLength(1);
  expect(state.workspaces[0]?.folders).toEqual([folderA, folderB]);
});

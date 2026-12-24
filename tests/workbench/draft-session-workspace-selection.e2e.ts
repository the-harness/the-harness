import { mkdir } from "node:fs/promises";
import { expect, test, waitForWorkbench } from "./fixtures.ts";

test("clicking New conversation from Welcome selects the New session child row under Scratch", async ({
  page,
}) => {
  await page.goto("/");
  await waitForWorkbench(page);
  await page.evaluate(async () =>
    (await import("/tests/workbench-workspace.fixture.ts")).openWelcome(),
  );

  const welcome = page.getByRole("tabpanel", { name: "Welcome", exact: true });
  await expect(welcome.getByRole("heading", { name: "Welcome to Harness" })).toBeVisible();
  await welcome.getByRole("button", { name: "New conversation", exact: true }).click();

  await expect(page.getByRole("tab", { name: "New conversation", exact: true })).toBeVisible({
    timeout: 15000,
  });
  await expect(page.getByRole("textbox", { name: "Message Harness", exact: true })).toBeFocused();

  const navigation = page.getByRole("region", { name: "Sessions", exact: true });
  await expect(navigation.locator(".sessions-panel")).toHaveClass(/current-conversation-selected/);
  await expect(
    navigation
      .getByRole("toolbar", { name: "Sessions actions", exact: true })
      .getByRole("button", { name: "Add remote workspace", exact: true }),
  ).toHaveCount(0);

  const tree = navigation.getByRole("tree", { name: "Sessions", exact: true });
  const scratchRow = tree.getByRole("treeitem", { name: /^Scratch\b/ });
  await expect(scratchRow).toBeVisible();
  await expect(scratchRow).toHaveAttribute("aria-selected", "false");

  const newSessionRow = tree.getByRole("treeitem", { name: /^New session\b/, selected: true });
  await expect(newSessionRow).toBeVisible();
  await expect(tree.getByRole("treeitem", { name: /^New workspace\b/ })).toBeVisible();
  await expect(tree.getByRole("treeitem", { name: /^New conversation\b/ })).toHaveCount(0);
});

test("New workspace row opens Create Workspace with Remote header action and click-outside dismissal", async ({
  page,
}) => {
  await page.goto("/");
  await waitForWorkbench(page);
  await page.evaluate(async () =>
    (await import("/tests/workbench-workspace.fixture.ts")).openWelcome(),
  );

  const navigation = page.getByRole("region", { name: "Sessions", exact: true });
  const tree = navigation.getByRole("tree", { name: "Sessions", exact: true });
  const newWorkspaceRow = tree.getByRole("treeitem", { name: /^New workspace\b/ });
  await expect(newWorkspaceRow).toBeVisible({ timeout: 15000 });
  await newWorkspaceRow.click();

  const picker = page.getByRole("dialog", { name: "Create Workspace", exact: true });
  await expect(picker).toBeVisible();
  await expect(picker.getByRole("listbox")).toHaveAttribute("aria-busy", "false", {
    timeout: 15000,
  });

  const remoteButton = picker.getByRole("button", { name: "Add Remote Workspace...", exact: true });
  await expect(remoteButton).toBeVisible();
  await remoteButton.click();

  await expect(picker).toHaveCount(0);
  const remotePicker = page.getByRole("dialog", { name: "Add Remote Workspace" });
  await expect(remotePicker).toBeVisible();

  // Click outside to dismiss the Add Remote Workspace quick pick.
  await page.mouse.click(10, 10);
  await expect(remotePicker).toHaveCount(0);
});

test("starting a draft conversation via a workspace New session row selects it and clears when switching away", async ({
  page,
}, testInfo) => {
  const folder = testInfo.outputPath("draft-selection-ws");
  await mkdir(folder, { recursive: true });

  await page.goto("/");
  await waitForWorkbench(page);

  const navigation = page.getByRole("region", { name: "Sessions", exact: true });
  await navigation
    .getByRole("toolbar", { name: "Sessions actions", exact: true })
    .getByRole("button", { name: "Create workspace", exact: true })
    .click();

  const picker = page.getByRole("dialog", { name: "Create Workspace", exact: true });
  await expect(picker.getByRole("listbox")).toHaveAttribute("aria-busy", "false", {
    timeout: 15000,
  });
  await picker.getByRole("combobox", { name: "Path", exact: true }).fill(folder);
  await picker.getByRole("option", { name: "draft-selection-ws", exact: true }).dblclick();
  await picker.getByRole("button", { name: "Create Workspace (1)", exact: true }).click();
  await expect(picker).toHaveCount(0);

  const tree = navigation.getByRole("tree", { name: "Sessions", exact: true });
  const workspaceRow = tree.getByRole("treeitem", { name: /^draft-selection-ws\b/ });
  await expect(workspaceRow).toBeVisible();

  const newSessionRow = tree.locator('[data-id^="new-session:"]').last();
  await newSessionRow.click();

  await expect(page.getByRole("textbox", { name: "Message Harness", exact: true })).toBeFocused();
  await expect(navigation.locator(".sessions-panel")).toHaveClass(/current-conversation-selected/);
  await expect(workspaceRow).toHaveAttribute("aria-selected", "false");
  await expect(newSessionRow).toHaveAttribute("aria-selected", "true");
  await expect(tree.getByRole("treeitem", { name: /^New conversation\b/ })).toHaveCount(0);

  await workspaceRow.locator(".vc-tree-label").click();
  await expect(page.getByRole("tab", { name: "draft-selection-ws", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(newSessionRow).toHaveAttribute("aria-selected", "false");
  await expect(workspaceRow).toHaveAttribute("aria-selected", "true");
});

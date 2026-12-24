import { expect, primaryActivityBar, test } from "./fixtures.ts";

test("Conversations is a sidebar heading that can be toggled and resized", async ({
  page,
}) => {
  await page.goto("/");
  const title = page.getByRole("heading", { name: "Conversations", exact: true });
  const activity = page.getByRole("button", { name: "Conversations", exact: true });
  const sidebar = page.getByRole("region", { name: "Conversations", exact: true });
  await expect(title).toBeVisible();
  await expect(page.getByRole("tab", { name: "Conversations", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Close Conversations", exact: true })).toHaveCount(
    0,
  );

  await activity.click();
  await expect(title).toBeHidden();
  await expect(activity).toHaveAttribute("aria-expanded", "false");
  await activity.click();
  await expect(title).toBeVisible();
  await page.keyboard.press("ControlOrMeta+b");
  await expect(title).toBeHidden();
  await page.keyboard.press("ControlOrMeta+b");
  await expect(title).toBeVisible();

  const before = (await sidebar.boundingBox())!;
  await page.mouse.move(before.x + before.width, before.y + before.height / 2);
  await page.mouse.down();
  await page.mouse.move(before.x + before.width + 70, before.y + before.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect
    .poll(async () => (await sidebar.boundingBox())!.width)
    .toBeGreaterThan(before.width + 30);

  const resized = (await sidebar.boundingBox())!.width;
  await expect.poll(() => page.evaluate(() =>
    JSON.parse(localStorage.getItem("harness.layout.v2") ?? "{}").widths?.left,
  )).toBeCloseTo(resized, 0);
  await page.reload();
  await expect(title).toBeVisible();
  await expect.poll(async () => (await sidebar.boundingBox())!.width).toBeCloseTo(resized, 0);
});

test("activity bar switches views in the primary left sidebar and toggles visibility while right auxiliary views group separately", async ({
  page,
}) => {
  await page.goto("/");
  const activity = primaryActivityBar(page);
  const conversationsButton = activity.getByRole("button", { name: "Conversations", exact: true });
  const extensionsButton = activity.getByRole("button", { name: "Extensions", exact: true });
  const conversationsHeading = page.getByRole("heading", { name: "Conversations", exact: true });
  const extensionsHeading = page.getByRole("heading", { name: "Extensions", exact: true });
  const filesButton = page.getByRole("button", { name: "Files", exact: true });
  const changesButton = page.getByRole("button", { name: "Changes", exact: true });

  await expect(activity.getByRole("button")).toHaveCount(3);
  await expect(conversationsHeading).toBeVisible();
  await expect(conversationsButton).toHaveClass(/active/);
  await expect(conversationsButton).toHaveAttribute("aria-expanded", "true");
  await expect(extensionsButton).not.toHaveClass(/active/);
  await expect(filesButton).toHaveAttribute("aria-expanded", "true");
  await expect(changesButton).toBeVisible();

  const initialLeftBox = (await page
    .getByRole("region", { name: "Conversations", exact: true })
    .boundingBox())!;
  const editorBox = (await page.locator(".editor-part").boundingBox())!;
  expect(initialLeftBox.x).toBeLessThan(editorBox.x);
  expect((await filesButton.boundingBox())!.x).toBeGreaterThan(editorBox.x);

  await extensionsButton.click();
  await expect(extensionsHeading).toBeVisible();
  await expect(conversationsHeading).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Extensions", exact: true })).toHaveCount(0);
  await expect(extensionsButton).toHaveClass(/active/);
  await expect(extensionsButton).toHaveAttribute("aria-expanded", "true");
  await expect(conversationsButton).not.toHaveClass(/active/);
  const extensionsBox = (await page
    .getByRole("region", { name: "Extensions", exact: true })
    .boundingBox())!;
  expect(extensionsBox.x).toBeCloseTo(initialLeftBox.x, 0);
  expect(extensionsBox.width).toBeCloseTo(initialLeftBox.width, 0);
  await expect(filesButton).toHaveAttribute("aria-expanded", "true");

  await extensionsButton.click();
  await expect(page.locator('[data-workbench-part="left"]')).toHaveJSProperty("inert", true);
  await expect(page.locator('[data-workbench-part="left"]')).not.toBeInViewport();
  await expect(extensionsButton).not.toHaveClass(/active/);
  await expect(extensionsButton).toHaveAttribute("aria-expanded", "false");
  await expect(filesButton).toHaveAttribute("aria-expanded", "true");

  await page.keyboard.press("ControlOrMeta+b");
  await expect(extensionsHeading).toBeVisible();
  await expect(extensionsButton).toHaveClass(/active/);

  await conversationsButton.click();
  await expect(conversationsHeading).toBeVisible();
  await expect(extensionsHeading).toHaveCount(0);
  await expect(conversationsButton).toHaveClass(/active/);

  await page.getByRole("button", { name: "Open command palette", exact: true }).click();
  await page
    .getByRole("combobox", { name: "Search commands", exact: true })
    .fill(">Show Extensions");
  await page.keyboard.press("Enter");
  await expect(extensionsHeading).toBeVisible();
  await expect(extensionsButton).toHaveClass(/active/);
});

test("primary side bar and activity bar can be moved symmetrically to the right via context menu and command palette", async ({
  page,
}) => {
  await page.goto("/");
  const activityNav = primaryActivityBar(page);
  const editor = page.locator(".editor-part");
  const primaryRegion = page.getByRole("region", { name: "Conversations", exact: true });
  const auxiliaryRegion = page.getByRole("region", { name: "Files", exact: true });

  const initialActivityBox = (await activityNav.boundingBox())!;
  const initialPrimaryBox = (await primaryRegion.boundingBox())!;
  const initialEditorBox = (await editor.boundingBox())!;
  const initialAuxBox = (await auxiliaryRegion.boundingBox())!;
  expect(initialActivityBox.x).toBeLessThan(initialPrimaryBox.x);
  expect(initialPrimaryBox.x).toBeLessThan(initialEditorBox.x);
  expect(initialEditorBox.x).toBeLessThan(initialAuxBox.x);

  const title = page.getByRole("heading", { name: "Conversations", exact: true });
  const titleRect = (await title.boundingBox())!;
  await page.mouse.click(titleRect.x + 20, titleRect.y + titleRect.height / 2, {
    button: "right",
  });
  const moveRightItem = page.getByRole("menuitem", {
    name: "Move Primary Side Bar Right",
    exact: true,
  });
  await expect(moveRightItem).toBeVisible();
  await moveRightItem.click();

  await expect(activityNav).toHaveClass(/right/);
  const rightActivityBox = (await activityNav.boundingBox())!;
  const rightPrimaryBox = (await primaryRegion.boundingBox())!;
  const rightEditorBox = (await editor.boundingBox())!;
  const rightAuxBox = (await auxiliaryRegion.boundingBox())!;
  expect(rightEditorBox.x).toBeLessThan(rightAuxBox.x);
  expect(rightAuxBox.x).toBeLessThan(rightPrimaryBox.x);
  expect(rightPrimaryBox.x).toBeLessThan(rightActivityBox.x);

  await expect
    .poll(() =>
      page.evaluate(() =>
        Object.values(localStorage).some((value) => value.includes('"side":"right"')),
      ),
    )
    .toBe(true);

  await page.reload();
  await expect(activityNav).toHaveClass(/right/);
  await expect(primaryRegion).toBeVisible();
  const reloadedPrimaryBox = (await primaryRegion.boundingBox())!;
  const reloadedActivityBox = (await activityNav.boundingBox())!;
  const reloadedAuxBox = (await auxiliaryRegion.boundingBox())!;
  expect(reloadedPrimaryBox.x).toBeLessThan(reloadedActivityBox.x);
  expect(reloadedPrimaryBox.x).toBeGreaterThan(700);
  expect(reloadedAuxBox.x).toBeLessThan(reloadedPrimaryBox.x);

  await page.getByRole("button", { name: "Open command palette", exact: true }).click();
  await page
    .getByRole("combobox", { name: "Search commands", exact: true })
    .fill(">Move primary sidebar");
  await page.keyboard.press("Enter");

  await expect(activityNav).toHaveClass(/left/);
  const restoredActivityBox = (await activityNav.boundingBox())!;
  const restoredPrimaryBox = (await primaryRegion.boundingBox())!;
  const restoredEditorBox = (await editor.boundingBox())!;
  const restoredAuxBox = (await auxiliaryRegion.boundingBox())!;
  expect(restoredActivityBox.x).toBeLessThan(restoredPrimaryBox.x);
  expect(restoredPrimaryBox.x).toBeLessThan(restoredEditorBox.x);
  expect(restoredEditorBox.x).toBeLessThan(restoredAuxBox.x);
});

test("inline conversation rename supports menu action, F2, validation, Escape cancel and Enter commit", async ({
  page,
}) => {
  await page.goto("/");
  const navigation = page.getByRole("region", { name: "Conversations", exact: true });
  const previousSelection = await navigation.evaluate(
    (element) => element.querySelector('[role="treeitem"][aria-selected="true"]')?.id,
  );
  await page.getByRole("button", { name: "Open command palette", exact: true }).click();
  await page
    .getByRole("combobox", { name: "Search commands", exact: true })
    .fill(">New conversation");
  await page.keyboard.press("Enter");
  await page.evaluate(async () => {
    await (await import("/tests/workbench-workspace.fixture.ts")).persistActiveSession();
  });
  const tree = navigation.getByRole("tree", { name: "Conversations", exact: true });
  const row = tree.getByRole("treeitem", { name: /^New conversation\b/, selected: true });
  await expect(row).toBeVisible();
  if (previousSelection) await expect(row).not.toHaveAttribute("id", previousSelection);
  await row.click({ button: "right" });
  await page
    .getByRole("menu", { name: "Actions for New conversation", exact: true })
    .getByRole("menuitem", { name: /Rename conversation/ })
    .click();

  const renameInput = row.getByRole("textbox", { name: "Conversation title", exact: true });
  await expect(renameInput).toBeFocused();
  await expect(renameInput).toHaveValue("New conversation");

  await renameInput.fill("   ");
  await expect(navigation.getByRole("alert")).toHaveText("Enter a name.");
  await renameInput.press("Enter");
  await expect(renameInput).toBeFocused();

  await renameInput.press("Escape");
  await expect(renameInput).toHaveCount(0);
  await expect(tree).toBeFocused();
  await expect(tree).toHaveAttribute("aria-activedescendant", (await row.getAttribute("id")) ?? "");

  await tree.press("F2");
  await expect(renameInput).toBeFocused();
  await renameInput.fill("Renamed workbench session");
  await renameInput.press("Enter");
  await expect(renameInput).toHaveCount(0);
  await expect(tree).toBeFocused();
  await expect(
    tree.getByRole("treeitem", { name: /^Renamed workbench session\b/, selected: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Renamed workbench session", exact: true }),
  ).toBeVisible();
});

test("sidebar widths do not jump when toggling, switching, or moving panels", async ({ page }) => {
  await page.goto("/");
  const left = page.getByRole("region", { name: "Conversations", exact: true });
  const right = page.getByRole("region", { name: "Files", exact: true });
  await expect(left).toBeVisible();
  await expect(right).toBeVisible();

  // Resize left sidebar to ~320px
  const leftBox0 = (await left.boundingBox())!;
  await page.mouse.move(leftBox0.x + leftBox0.width, leftBox0.y + leftBox0.height / 2);
  await page.mouse.down();
  await page.mouse.move(leftBox0.x + 320, leftBox0.y + leftBox0.height / 2, { steps: 10 });
  await page.mouse.up();
  const leftWidth = (await left.boundingBox())!.width;
  expect(leftWidth).toBeGreaterThan(300);

  // Resize right sidebar to ~350px
  const rightBox0 = (await right.boundingBox())!;
  await page.mouse.move(rightBox0.x, rightBox0.y + rightBox0.height / 2);
  await page.mouse.down();
  await page.mouse.move(rightBox0.x + rightBox0.width - 350, rightBox0.y + rightBox0.height / 2, {
    steps: 10,
  });
  await page.mouse.up();
  const rightWidth = (await right.boundingBox())!.width;
  expect(rightWidth).toBeGreaterThan(330);

  const secondary = page
    .getByRole("group", { name: "Layout controls" })
    .getByRole("button", { name: "Toggle workspace panel" });
  await secondary.click();
  await expect(page.locator('[data-workbench-part="right"]')).toHaveJSProperty("inert", true);
  await expect(page.locator('[data-workbench-part="right"]')).not.toBeInViewport();
  expect(Math.abs((await left.boundingBox())!.width - leftWidth)).toBeLessThanOrEqual(2);
  await secondary.click();
  await expect(right).toBeVisible();
  expect(Math.abs((await left.boundingBox())!.width - leftWidth)).toBeLessThanOrEqual(2);
  expect(Math.abs((await right.boundingBox())!.width - rightWidth)).toBeLessThanOrEqual(2);

  // Toggle left sidebar off and on -> right width must not jump, left width must be restored
  await page.keyboard.press("ControlOrMeta+b");
  await expect(page.locator('[data-workbench-part="left"]')).toHaveJSProperty("inert", true);
  await expect(page.locator('[data-workbench-part="left"]')).not.toBeInViewport();
  expect(Math.abs((await right.boundingBox())!.width - rightWidth)).toBeLessThanOrEqual(2);

  await page.keyboard.press("ControlOrMeta+b");
  await expect(left).toBeVisible();
  expect(Math.abs((await left.boundingBox())!.width - leftWidth)).toBeLessThanOrEqual(2);
  expect(Math.abs((await right.boundingBox())!.width - rightWidth)).toBeLessThanOrEqual(2);

  await primaryActivityBar(page)
    .getByRole("button", { name: "Extensions", exact: true })
    .click();
  const extensions = page.getByRole("region", { name: "Extensions", exact: true });
  await expect(extensions).toBeVisible();
  expect(Math.abs((await extensions.boundingBox())!.width - leftWidth)).toBeLessThanOrEqual(2);
  expect(Math.abs((await right.boundingBox())!.width - rightWidth)).toBeLessThanOrEqual(2);

  await page.getByRole("button", { name: "Changes", exact: true }).click();
  const changes = page.getByRole("region", { name: "Changes", exact: true });
  await expect(changes).toBeVisible();
  expect(Math.abs((await changes.boundingBox())!.width - rightWidth)).toBeLessThanOrEqual(2);
  expect(Math.abs((await extensions.boundingBox())!.width - leftWidth)).toBeLessThanOrEqual(2);
});

test("primary sidebar falls back to the first available view in its active stack", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByRole("region", { name: "Sessions", exact: true })).toBeVisible();
  await page.evaluate(() => {
    const key = "harness:core:ui-primary-sidebar";
    const stored = JSON.parse(localStorage.getItem(key) ?? "{}");
    const next = JSON.stringify({ ...stored, active: ["missing-extension-view", "sessions"] });
    localStorage.setItem(key, next);
    sessionStorage.setItem(key, next);
  });
  await page.reload();
  await expect(page.getByRole("region", { name: "Sessions", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Toggle primary sidebar", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

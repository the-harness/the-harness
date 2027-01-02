import { expect, test, type Page, waitForWorkbench } from "./fixtures.ts";
import { mkdir } from "node:fs/promises";

async function createConversation(page: Page) {
  await page.goto("/");
  await waitForWorkbench(page);
  await page.evaluate(async () =>
    (await import("/tests/workbench-workspace.fixture.ts")).createPersistedSession({ send: false }),
  );
  const tree = page.getByRole("tree", { name: "Sessions", exact: true });
  const selected = tree.getByRole("treeitem", { selected: true });
  await expect(selected).toBeVisible();
  const id = await selected.getAttribute("data-id");
  return { tree, row: tree.locator(`[data-id="${id}"]`) };
}

test("revealing the opposite sidebar keeps the Sessions focus outline inside the workbench", async ({
  page,
}) => {
  const { tree, row } = await createConversation(page);
  await row.click();
  await tree.focus();
  await expect(row).toHaveCSS("outline-style", "solid");

  const opposite = page.locator('[data-workbench-part="right"]');
  await expect(opposite).toBeVisible();
  await opposite.evaluate((pane) => pane.scrollIntoView({ block: "nearest", inline: "center" }));
  await expect(row).toBeInViewport({ ratio: 1 });
});

test("expanding another session while typing keeps only the current conversation's guide", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  const { tree, row } = await createConversation(page);
  const [parentId, childId] = await page.evaluate(async () => {
    const fixture = await import("/tests/workbench-workspace.fixture.ts");
    const [parent] = await fixture.createSessions(1);
    const [child] = await fixture.createSessions(1, parent);
    return [parent, child];
  });
  const parent = tree.locator(`[data-id="${parentId}"]`);
  const child = tree.locator(`[data-id="${childId}"]`);
  const twistie = parent.locator(".vc-tree-twistie");
  const guides = child.locator(".vc-tree-indent-guide");
  const composer = page.getByRole("textbox", { name: "Message Harness", exact: true });
  async function expectCurrentConversationGuide() {
    await expect(composer).toBeFocused();
    await expect(row).toHaveAttribute("aria-selected", "true");
    await expect(tree).toHaveAttribute("aria-activedescendant", (await row.getAttribute("id"))!);
    await expect(row).toHaveCSS("outline-style", "solid");
    await expect(guides).toHaveCount(2);
    await expect(guides.first()).toHaveCSS("opacity", "1");
    await expect(guides.last()).toHaveCSS("opacity", "0");
  }

  try {
    await row.click();
    await expect(composer).toBeFocused();
    await expect(parent).toHaveAttribute("aria-expanded", "true");
    await twistie.click();
    await expect(child).toHaveCount(0);
    await twistie.click();
    await page.mouse.move(0, 0);
    await expectCurrentConversationGuide();

    await child.hover();
    await expect(guides.last()).toHaveCSS("opacity", "1");
    await expect(guides.last()).toHaveCSS("border-left-color", "rgba(169, 169, 169, 0.4)");

    await tree.focus();
    await twistie.click();
    await tree.press("ArrowRight");
    await page.mouse.move(0, 0);
    await expect(tree).toHaveAttribute("aria-activedescendant", (await parent.getAttribute("id"))!);
    await expect(row).toHaveAttribute("aria-selected", "true");
    await expect(guides.first()).toHaveCSS("opacity", "1");
    await expect(guides.last()).toHaveCSS("opacity", "1");

    await page.getByRole("button", { name: "Open command palette", exact: true }).focus();
    await composer.focus();
    await expectCurrentConversationGuide();

    await parent.locator(".vc-tree-label").click();
    await page.mouse.move(0, 0);
    await expect(composer).toBeFocused();
    await expect(parent).toHaveAttribute("aria-selected", "true");
    await expect(guides.first()).toHaveCSS("opacity", "0");
    await expect(guides.last()).toHaveCSS("opacity", "1");
  } finally {
    await page.evaluate(async (ids) =>
      (await import("/tests/workbench-workspace.fixture.ts")).removeSessions(ids), [childId, parentId]);
  }
});

test("the active session keeps its themed selection outline while typing", async ({ page }) => {
  const { tree, row } = await createConversation(page);
  await tree.evaluate((element) => {
    element.style.setProperty("--vscode-list-focusAndSelectionOutline", "#90c2f9");
    element.style.setProperty("--vscode-list-activeSelectionIconForeground", "#fff");
    element.style.setProperty("--active-selection-fg", "#fefefe");
    element.style.setProperty("--active-selection", "#005fb8");
  });
  await row.click();
  const composer = page.getByRole("textbox", { name: "Message Harness", exact: true });
  for (const target of [tree, composer]) {
    await target.focus();
    await expect(target).toBeFocused();
    await expect(row).toHaveCSS("outline-color", "rgb(144, 194, 249)");
    await expect(row).toHaveCSS("background-color", "rgb(0, 95, 184)");
    await expect(row).toHaveCSS("color", "rgb(254, 254, 254)");
    await expect(row.locator(".vc-tree-node-icon")).toHaveCSS("color", "rgb(255, 255, 255)");
  }
});

test("conversation rename keeps IME Enter and Escape inside the focused editor", async ({
  page,
}) => {
  const { tree, row } = await createConversation(page);
  await row.click();
  await tree.press("F3");
  const find = page.getByRole("textbox", { name: "Find in tree" });
  await find.fill("New conversation");
  await page.getByRole("button", { name: "Filter", exact: true }).click();
  await find.press("Enter");
  await tree.press("F2");
  await expect(find).toHaveCount(0);
  const rename = row.getByRole("textbox", { name: "Conversation title", exact: true });
  await expect(rename).toBeFocused();
  await rename.fill("draft title");
  await rename.dispatchEvent("compositionstart");
  await rename.dispatchEvent("keydown", { key: "Enter", code: "Enter", isComposing: true });
  await expect(rename).toBeFocused();
  await expect(rename).toHaveValue("draft title");
  await rename.dispatchEvent("keydown", { key: "Escape", code: "Escape", isComposing: true });
  await expect(rename).toBeFocused();
  await rename.dispatchEvent("compositionend");
  await rename.press("Enter");
  await expect(rename).toHaveCount(0);
  await expect(row).toHaveAccessibleName(/^draft title/);
  await expect(tree).toBeFocused();
});

test("leaving conversation rename commits without stealing focus from the composer", async ({
  page,
}) => {
  const { tree, row } = await createConversation(page);
  await row.click();
  await tree.press("F2");
  const rename = row.getByRole("textbox", { name: "Conversation title", exact: true });
  await rename.fill("Renamed without focus theft");
  const composer = page.getByRole("textbox", { name: "Message Harness", exact: true });
  await page.evaluate(() => {
    const trace: string[] = [];
    (window as unknown as { renameFocusTrace: string[] }).renameFocusTrace = trace;
    document.addEventListener("focusin", (event) => {
      const target = event.target as HTMLElement;
      trace.push(
        target.getAttribute("aria-label") ?? target.getAttribute("role") ?? target.tagName,
      );
    });
  });
  await composer.click();
  await expect(rename).toHaveCount(0);
  await expect(row).toHaveAccessibleName(/^Renamed without focus theft\b/);
  await expect(composer).toBeFocused();
  await page.keyboard.type("Keep typing here");
  await expect(composer).toHaveValue("Keep typing here");
  await expect(composer).toBeFocused();
  expect(
    await page.evaluate(
      () => (window as unknown as { renameFocusTrace: string[] }).renameFocusTrace,
    ),
  ).toEqual(["Message Harness"]);
});

test("conversation context menu dismissal retains the clicked row and restores tree focus", async ({
  page,
}) => {
  const { tree, row } = await createConversation(page);
  await page.getByRole("textbox", { name: "Message Harness", exact: true }).click();
  await row.click({ button: "right" });
  const menu = page.getByRole("menu", { name: "Actions for New conversation", exact: true });
  await expect(menu).toBeFocused();
  await expect(row).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(tree).toBeFocused();
  await expect(tree).toHaveAttribute("aria-activedescendant", (await row.getAttribute("id"))!);
});

test("workspace selection keeps tree focus while its new-conversation action focuses the composer", async ({
  page,
}, testInfo) => {
  const folder = testInfo.outputPath("focus-workspace");
  await mkdir(folder, { recursive: true });
  await page.goto("/");
  await page.getByRole("toolbar", { name: "Sessions actions" }).getByRole("button", { name: "Create workspace", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Create Workspace", exact: true });
  await expect(picker.getByRole("listbox")).toHaveAttribute("aria-busy", "false");
  await picker.getByRole("combobox", { name: "Path", exact: true }).fill(folder);
  await picker.getByRole("option", { name: "focus-workspace", exact: true }).dblclick();
  await picker.getByRole("button", { name: "Create Workspace (1)", exact: true }).click();
  await expect(picker).toBeHidden();

  const tree = page.getByRole("tree", { name: "Sessions", exact: true });
  const workspace = tree.getByRole("treeitem", { name: /^focus-workspace,/ }).last();
  const add = tree.locator('[data-id^="new-session:"]').last();
  const composer = page.getByRole("textbox", { name: "Message Harness", exact: true });
  await tree.press("End");
  await add.click();
  await expect(composer).toBeFocused();

  await page.evaluate(() => {
    const state = window as typeof window & { sessionTreeFocus: string[] };
    state.sessionTreeFocus = [];
    document.addEventListener("focusin", (event) => {
      if (event.target instanceof HTMLElement) {
        state.sessionTreeFocus.push(event.target.getAttribute("role") ?? event.target.tagName);
      }
    });
  });
  await workspace.locator(".vc-tree-label").click();
  await expect(page.getByRole("tab", { name: "focus-workspace", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(tree).toBeFocused();
  const focused = await page.evaluate(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return (window as typeof window & { sessionTreeFocus: string[] }).sessionTreeFocus;
  });
  expect(focused).toEqual(["tree"]);

  await page.getByRole("textbox", { name: "Workspace name", exact: true }).click();
  await expect(workspace).toHaveAttribute("aria-selected", "true");
  await expect(workspace).toHaveCSS("outline-style", "none");

  await add.click();
  await expect(composer).toBeFocused();
  await composer.fill("A new conversation starts here");
  await expect(composer).toHaveValue("A new conversation starts here");
});

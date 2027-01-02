import { expect, test } from "./component-fixtures.ts";

test.beforeEach(async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/tree-focus.fixture.ts");
});

test.describe("high-DPI tree focus", () => {
  test.use({ deviceScaleFactor: 2 });

  test("the entire focus outline paints over the active indent guide", async ({ page }) => {
    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
    const tree = page.getByRole("tree");
    await tree.press("ArrowDown");
    await tree.press("Space");
    const row = tree.getByRole("treeitem", { selected: true });
    await expect(row).toHaveCSS("outline-width", "1px");
    const guide = row.locator(".vc-tree-indent-guide.active");
    await expect(guide).toHaveCSS("opacity", "1");

    const bounds = (await row.boundingBox())!;
    const guideX = (await guide.boundingBox())!.x - bounds.x;
    const screenshot = await row.screenshot({ scale: "device" });
    const pixels = await page.evaluate(async ({ source, guideX, rowHeight }) => {
      const image = await createImageBitmap(await (await fetch(source)).blob());
      const width = image.width;
      const height = rowHeight * devicePixelRatio;
      const context = new OffscreenCanvas(width, image.height).getContext("2d")!;
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(0, 0, width, image.height);
      const colorAt = (x: number, y: number) => {
        const offset = (y * width + x) * 4;
        return data.subarray(offset, offset + 3).join(",");
      };
      // Outward rounding can include pixels from the preceding row at fractional origins.
      const left = colorAt(0, Math.floor(image.height / 2));
      let top = 0;
      while (top + height < image.height && colorAt(0, top) !== left) top++;
      const edges = new Set<string>();
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          if (Math.min(x, y, width - 1 - x, height - 1 - y) >= devicePixelRatio) continue;
          edges.add(colorAt(x, top + y));
        }
      }
      return { edges: [...edges], guide: colorAt(guideX * devicePixelRatio, top + height / 2) };
    }, {
      source: `data:image/png;base64,${screenshot.toString("base64")}`,
      guideX,
      rowHeight: bounds.height,
    });
    expect(pixels).toEqual({ edges: ["0,144,241"], guide: "169,169,169" });
  });
});

test("a selected sticky ancestor keeps the theme's selection outline on keyboard focus", async ({
  page,
}) => {
  const tree = page.getByRole("tree");
  await tree.evaluate((element) => {
    element.style.setProperty("--vscode-list-focusOutline", "#005fb8");
    element.style.setProperty("--vscode-list-focusAndSelectionOutline", "#90c2f9");
  });
  const root = tree.getByRole("treeitem", { name: "Workspace", exact: true });
  await root.locator(".vc-tree-label").click();
  await expect(root).toHaveCSS("outline-color", "rgb(144, 194, 249)");
  await tree.locator(".vc-tree-viewport").evaluate((view) => { view.scrollTop = 220; });
  await expect(root).toHaveClass(/sticky/);
  await tree.press("Tab");
  await expect(root).toBeFocused();
  await expect(root).toHaveAttribute("aria-selected", "true");
  await expect(root).toHaveCSS("outline-color", "rgb(144, 194, 249)");
});

test("tree roots have no extra indent and children keep one compact indent step", async ({ page }) => {
  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  const root = tree.getByRole("treeitem", { name: "Workspace", exact: true });
  const child = tree.getByRole("treeitem", { name: /^Conversation 1,/ });
  const bounds = await tree.boundingBox();
  expect(bounds).not.toBeNull();
  const rootIcon = await root.locator(".vc-tree-node-icon").boundingBox();
  const childIcon = await child.locator(".vc-tree-node-icon").boundingBox();
  const arrow = root.locator(".vc-twistie-icon");
  await expect(root.locator(".vc-tree-twistie")).toHaveCSS("padding-left", "8px");
  expect(rootIcon!.x - bounds!.x).toBe(30);
  expect(childIcon!.x - rootIcon!.x).toBe(8);
  expect((await child.locator(".vc-tree-indent-guide").boundingBox())!.x - bounds!.x).toBe(16);
  expect((await root.boundingBox())!.width).toBe(bounds!.width);
  await arrow.click();
  await expect(root).toHaveAttribute("aria-expanded", "false");
  await expect(child).toHaveCount(0);
  await arrow.click();
  await expect(child).toBeVisible();
});

test("clicking a tree action transfers focus directly to the action", async ({ page }) => {
  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  await page.getByRole("button", { name: "Before tree", exact: true }).focus();
  await tree.getByRole("treeitem", { name: /^Conversation 2,/ }).hover();
  await page.evaluate(() => {
    const focus: string[] = [];
    (window as unknown as { focusTrace: string[] }).focusTrace = focus;
    document.addEventListener("focusin", (event) => {
      const target = event.target as HTMLElement;
      focus.push(
        target.getAttribute("aria-label") ?? target.getAttribute("role") ?? target.tagName,
      );
    });
  });
  const rename = tree
    .getByRole("treeitem", { name: /^Conversation 2,/ })
    .getByRole("button", { name: "Rename conversation", exact: true });
  await rename.click();
  await expect(rename).toBeFocused();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { focusTrace: string[] }).focusTrace))
    .toEqual(["Rename conversation"]);
});

test("collapsing a branch repairs logical focus without stealing DOM focus", async ({ page }) => {
  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  await tree.getByRole("treeitem", { name: /^Conversation 2,/ }).click();
  const collapse = page.getByRole("button", { name: "Collapse workspace", exact: true });
  await collapse.click();
  const parent = tree.getByRole("treeitem", { name: "Workspace", exact: true });
  await expect(tree).toHaveAttribute("aria-activedescendant", (await parent.getAttribute("id"))!);
  await expect(collapse).toBeFocused();
  await tree.focus();
  await tree.press("ArrowDown");
  const next = tree.getByRole("treeitem", { name: "Other workspace", exact: true });
  await expect(tree).toHaveAttribute("aria-activedescendant", (await next.getAttribute("id"))!);
});

test("removing the focused row keeps keyboard navigation at its visible neighbor", async ({
  page,
}) => {
  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  await tree.getByRole("treeitem", { name: /^Conversation 2,/ }).click();
  const remove = page.getByRole("button", { name: "Remove focused conversation", exact: true });
  await remove.click();
  const next = tree.getByRole("treeitem", { name: /^Conversation 3,/ });
  await expect(tree).toHaveAttribute("aria-activedescendant", (await next.getAttribute("id"))!);
  await expect(remove).toBeFocused();
  await tree.focus();
  await tree.press("ArrowDown");
  const following = tree.getByRole("treeitem", { name: /^Conversation 4,/ });
  await expect(tree).toHaveAttribute(
    "aria-activedescendant",
    (await following.getAttribute("id"))!,
  );
});

test("returning to a scrolled tree reveals its focused row", async ({ page }) => {
  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  const row = tree.getByRole("treeitem", { name: /^Conversation 2,/ });
  await row.click();
  const id = (await row.getAttribute("id"))!;
  await tree.hover();
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, 900);
  await expect(row).toHaveCount(0);
  await page.getByRole("button", { name: "Before tree", exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(tree).toBeFocused();
  await expect(tree).toHaveAttribute("aria-activedescendant", id);
  await expect(row).toBeVisible();
});

test("Home and End move tree focus to visible edges without changing selection", async ({
  page,
}) => {
  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  await tree.getByRole("treeitem", { name: /^Conversation 2,/ }).click();
  await tree.press("End");
  const last = tree.getByRole("treeitem", { name: "Other workspace", exact: true });
  await expect(last).toBeVisible();
  await expect(tree).toHaveAttribute("aria-activedescendant", (await last.getAttribute("id"))!);
  await tree.press("Home");
  const first = tree.getByRole("treeitem", { name: "Workspace", exact: true });
  await expect(first).toBeVisible();
  await expect(tree).toHaveAttribute("aria-activedescendant", (await first.getAttribute("id"))!);
  await expect(tree.getByRole("treeitem", { name: /^Conversation 2,/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

test("clicking another row after scrolling does not reveal the previously focused row", async ({
  page,
}) => {
  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  await tree.getByRole("treeitem", { name: /^Conversation 2,/ }).click();
  await tree.hover();
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, 900);
  await expect(tree.getByRole("treeitem", { name: /^Conversation 2,/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Before tree", exact: true }).focus();
  const row = tree.getByRole("treeitem", { name: /^Conversation 10,/ });
  await expect(row).toBeVisible();
  await row.click();
  await expect(tree).toBeFocused();
  await expect(row).toHaveAttribute("aria-selected", "true");
  await expect(tree).toHaveAttribute("aria-activedescendant", (await row.getAttribute("id"))!);
});

test("indent guides keep active guide visible when unfocused and use distinct stroke colors", async ({
  page,
}) => {
  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  const child = tree.getByRole("treeitem", { name: /^Conversation 1,/ });
  const guide = child.locator(".vc-tree-indent-guide");

  await page.mouse.move(0, 0);
  await expect(guide).not.toHaveClass(/active/);
  await expect(guide).toHaveCSS("opacity", "0");

  await tree.hover();
  await expect(guide).toHaveCSS("opacity", "1");
  await expect(guide).toHaveCSS("border-left-color", "rgba(88, 88, 88, 0.4)");

  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
  await expect(guide).toHaveCSS("border-left-color", "rgba(169, 169, 169, 0.4)");

  await child.click();
  await page.getByRole("button", { name: "Before tree", exact: true }).focus();
  await page.mouse.move(0, 0);

  await expect(guide).toHaveClass(/active/);
  await expect(guide).toHaveCSS("opacity", "1");
  await expect(guide).toHaveCSS("border-left-color", "rgb(169, 169, 169)");
});

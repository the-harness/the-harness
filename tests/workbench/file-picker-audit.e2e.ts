import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "./component-fixtures.ts";

async function openPicker(page: Page, root: string, options = {}) {
  await page.goto("/tests/empty.html");
  await page.evaluate(async ({ root, options }) =>
    (await import("/tests/file-picker-audit.fixture.ts")).openFiles(root, options), { root, options });
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("listbox")).toHaveAttribute("aria-busy", "false");
  return dialog;
}

test("file picker long titles keep the close action visible", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("title-folder");
  await mkdir(root, { recursive: true });
  await page.setViewportSize({ width: 390, height: 640 });
  const dialog = await openPicker(page, root, { title: "SelectFilesFromTheVeryLongWorkspaceNameWithoutAnySpaces".repeat(3) });
  const close = dialog.getByRole("button", { name: "Close", exact: true });
  await expect(close).toBeInViewport({ ratio: 1 });
  await close.click();
  await expect(dialog).toHaveCount(0);
});

test("file picker long confirmation labels preserve footer actions on narrow screens", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("filter-folder");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "result.txt"), "");
  await page.setViewportSize({ width: 320, height: 640 });
  const label = "OpenSelectedFilesInTheConfiguredWorkspace".repeat(3);
  const dialog = await openPicker(page, root, { confirmLabel: label });
  await dialog.getByRole("option", { name: "result.txt", exact: true }).click();
  const confirm = dialog.getByRole("button", { name: label, exact: true });
  await expect(confirm).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toBeInViewport({ ratio: 1 });
  await confirm.click();
  await expect(dialog).toHaveCount(0);
});

test("file picker exposes the highlighted path suggestion to assistive technology", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("accessible-folder");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "result.txt"), "");
  const dialog = await openPicker(page, root);
  const path = dialog.getByRole("combobox", { name: "Path", exact: true });
  await path.fill("result");
  const row = dialog.getByRole("option", { name: "result.txt", exact: true });
  await expect(row).toHaveClass(/active/);
  expect(await row.getAttribute("id")).toBeTruthy();
  await expect(path).toHaveAttribute("aria-activedescendant", (await row.getAttribute("id"))!);
  await expect(path).toHaveAttribute("aria-controls", (await dialog.getByRole("listbox").getAttribute("id"))!);
  await path.press("Enter");
  await expect(dialog).toHaveCount(0);
});

test("file picker cannot open stale file rows while a directory listing is loading", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("pending-folder");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "result.txt"), "");
  try {
    const dialog = await openPicker(page, root, { multiple: false });
    await page.evaluate(async () => (await import("/tests/file-picker-audit.fixture.ts")).holdNextListing());
    await dialog.getByRole("button", { name: "Show hidden files", exact: true }).click();
    await expect(dialog.getByRole("listbox")).toHaveAttribute("aria-busy", "true");
    const row = dialog.getByRole("option", { name: "result.txt", exact: true });
    await row.dispatchEvent("dblclick");
    await expect(dialog).toBeVisible();
    await expect(row).toBeDisabled();
    await page.evaluate(async () => (await import("/tests/file-picker-audit.fixture.ts")).releaseListing());
    await expect(row).toBeEnabled();
    await row.press("Enter");
    await expect(dialog).toHaveCount(0);
  } finally { await page.evaluate(async () => (await import("/tests/file-picker-audit.fixture.ts")).releaseListing()); }
});

test("file picker keeps a visible loading indicator with reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const dialog = await openPicker(page, "/workspace");
  try {
    await page.evaluate(async () => (await import("/tests/file-picker-audit.fixture.ts")).holdNextListing());
    await dialog.getByRole("button", { name: "Show hidden files", exact: true }).click();
    await expect(dialog.getByRole("listbox")).toHaveAttribute("aria-busy", "true");
    const progress = dialog.locator(".fp-progress");
    await expect(progress).toBeVisible();
    await expect.poll(() => progress.evaluate((element) => {
      const marker = getComputedStyle(element, "::after");
      return { animation: marker.animationName, left: marker.left };
    })).toEqual({ animation: "none", left: "0px" });
  } finally {
    await page.evaluate(async () => (await import("/tests/file-picker-audit.fixture.ts")).releaseListing());
  }
  await expect(dialog.locator(".fp-progress")).toHaveCount(0);
});

test("multi-folder picker keeps confirmation visible after adding folders in a short viewport", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("multi-folder");
  await mkdir(root, { recursive: true });
  await page.setViewportSize({ width: 390, height: 260 });
  const dialog = await openPicker(page, root, { mode: "directory" });
  for (const name of ["Folder 1", "Folder 2", "Folder 3", "Folder 4"]) {
    await dialog.getByRole("button", { name: `Add ${name}`, exact: true }).click();
  }
  await expect(dialog.getByRole("button", { name: "Open (4)", exact: true })).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole("button", { name: `Remove ${root}/Folder 1`, exact: true })).toBeInViewport({ ratio: 1 });
  await dialog.getByRole("button", { name: `Remove ${root}/Folder 4`, exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Open (3)", exact: true })).toBeInViewport({ ratio: 1 });
});

test("file picker footer buttons keep primary and secondary layer styles", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("button-styles");
  await mkdir(root, { recursive: true });
  const dialog = await openPicker(page, root, {
    mode: "directory",
    multiple: true,
    title: "Create Workspace",
    confirmLabel: "Create Workspace",
  });
  const confirm = dialog.getByRole("button", { name: /Create Workspace/ });
  const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
  const styles = await page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.backgroundColor = "var(--button)";
    probe.style.color = "var(--button-fg, white)";
    document.body.append(probe);
    const expected = getComputedStyle(probe);
    const result = {
      expectedBg: expected.backgroundColor,
      expectedFg: expected.color,
    };
    probe.remove();
    return result;
  });
  await expect(confirm).toHaveCSS("background-color", styles.expectedBg);
  await expect(confirm).toHaveCSS("color", styles.expectedFg);
  await expect(confirm).toHaveCSS("border-top-width", "1px");
  await expect(cancel).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(cancel).toHaveCSS("border-top-width", "1px");
});

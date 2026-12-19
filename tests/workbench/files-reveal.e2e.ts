import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

test("reveals an extension resource in Files without opening it or changing business state", async ({ page }) => {
  const artifacts = join(import.meta.dirname, "../../temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "files-reveal-"));
  const workspace = join(root, "workspace");
  const extension = join(root, "extensions/reveal");
  mkdirSync(join(workspace, "nested/deeper"), { recursive: true });
  mkdirSync(extension, { recursive: true });
  const target = join(workspace, "nested/deeper/resource #1.txt");
  const keep = join(workspace, "keep.txt");
  writeFileSync(target, "resource stays on disk\n");
  writeFileSync(keep, "Keep this editor open\n");
  writeFileSync(join(root, "outside.txt"), "Outside the active workspace\n");
  execFileSync("git", ["init", "--quiet", workspace]);
  execFileSync("git", ["-C", workspace, "add", "."]);
  const index = readFileSync(join(workspace, ".git/index"));
  writeFileSync(join(extension, "package.json"), JSON.stringify({
    publisher: "fixture", name: "reveal", version: "1.0.0", main: "index.cjs",
    activationEvents: ["onCommand:fixture.reveal"],
  }));
  writeFileSync(join(extension, "index.cjs"), `
    const vscode = require("vscode");
    exports.activate = ({ subscriptions }) => subscriptions.push(
      vscode.commands.registerCommand("fixture.reveal", (path, scheme = "file") =>
        vscode.commands.executeCommand("revealInExplorer", vscode.Uri.file(path).with({ scheme }))),
    );
  `);

  await page.goto("/");
  await expect(page.getByRole("button", { name: "Open command palette" })).toBeVisible();
  await page.evaluate(async ({ workspace, extensions }) => {
    await (await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(workspace, extensions);
  }, { workspace, extensions: join(root, "extensions") });
  await expect.poll(() => page.evaluate(async () =>
    (await import("/tests/vscode-virtual-workbench.fixture.ts")).activeHost(),
  )).toBeTruthy();
  const sessionId = (await page.evaluate(async () =>
    (await import("/tests/vscode-virtual-workbench.fixture.ts")).activeHost(),
  ))!;
  const execute = (path: string, scheme = "file") => page.evaluate(async ({ sessionId, path, scheme }) =>
    (await import("/tests/vscode-virtual-workbench.fixture.ts")).execute(sessionId, "fixture.reveal", [path, scheme]),
  { sessionId, path, scheme });
  const snapshot = () => page.evaluate(async () =>
    (await import("/tests/files-reveal.fixture.ts")).snapshot(),
  );
  await page.evaluate(async (keep) => {
    await (await import("/tests/vscode-builtin-languages.fixture.ts")).openDocument(keep);
  }, keep);
  await expect(page.locator(".file-editor-view .view-lines")).toContainText("Keep this editor open");
  await page.evaluate(async () => (await import("/tests/files-reveal.fixture.ts")).collapse());
  await expect.poll(() => page.evaluate(() => {
    const activeId = JSON.parse(localStorage.getItem("harness:core:ui-workspace:local") ?? "{}").activeWorkspaceId ?? "default";
    const layout = JSON.parse(localStorage.getItem(`harness:workspace:${activeId}:core:ui-workbench:editor-layout`) ?? "{}");
    return Object.values<{ title: string }>(layout.editor?.panels ?? {}).map((panel) => panel.title);
  })).toContain("keep.txt");
  const before = await snapshot();

  expect(await execute(target)).toBe(true);
  const tree = page.getByRole("tree", { name: "Explorer", exact: true });
  const row = tree.getByRole("treeitem", { name: "resource #1.txt", exact: true });
  await expect(tree.getByRole("treeitem", { name: "nested", exact: true })).toHaveAttribute("aria-expanded", "true");
  await expect(tree.getByRole("treeitem", { name: "deeper", exact: true })).toHaveAttribute("aria-expanded", "true");
  await expect(row).toBeVisible();
  await expect(row).toHaveAttribute("aria-selected", "true");
  await expect(tree).toHaveAttribute("aria-activedescendant", (await row.getAttribute("id"))!);
  await expect(page.getByRole("tab", { name: /keep\.txt/ })).toHaveAttribute("aria-selected", "true");
  await expect.poll(async () => (await snapshot()).business).toEqual(before.business);
  const revealed = await snapshot();
  expect(await page.evaluate(async (target) =>
    (await import("/tests/files-reveal.fixture.ts")).reveal(target), target,
  )).toBe(true);
  expect(await execute(join(workspace, "missing"))).toBe(false);
  expect(await execute(join(workspace, "absent/file.txt"))).toBe(false);
  expect(await execute(join(root, "outside.txt"))).toBe(false);
  expect(await execute(target, "fixture")).toBe(false);
  expect(await snapshot()).toEqual(revealed);
  expect(readFileSync(target, "utf8")).toBe("resource stays on disk\n");
  expect(readFileSync(join(workspace, ".git/index"))).toEqual(index);
});

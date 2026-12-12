import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "./fixtures.ts";

const builtins = process.env.HARNESS_VSCODE_EXTENSIONS_DIR ??
  process.env.HARNESS_VSCODE_BUILTINS_DIR ??
  "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions";

test("the installed Git extension stages and unstages the selected Changes row", async ({ page }, testInfo) => {
  test.skip(!existsSync(join(builtins, "git/package.json")), "The desktop Git extension is required");
  test.setTimeout(180_000);
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "builtin-git-menus-"));
  const workspace = join(root, "repo");
  const extensions = join(root, "extensions");
  mkdirSync(workspace);
  mkdirSync(extensions);
  try {
    for (const name of ["git-base", "git", "github"])
      symlinkSync(join(builtins, name), join(extensions, name), "junction");
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", workspace, ...args], { encoding: "utf8" }).trim();
    git("init", "-q");
    writeFileSync(join(workspace, "tracked.txt"), "initial\n");
    git("add", "tracked.txt");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "-c", "commit.gpgSign=false", "commit", "-qm", "initial");
    writeFileSync(join(workspace, "tracked.txt"), "changed\n");
    writeFileSync(join(workspace, "other.txt"), "keep this unstaged\n");
    await page.goto("/", { timeout: 90_000 });
    await expect(page.getByRole("button", { name: "Open command palette" })).toBeVisible({ timeout: 45_000 });
    await page.evaluate(async ({ workspace, extensions }) =>
      (await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(workspace, extensions, true),
      { workspace, extensions });
    await page.getByRole("button", { name: "Changes", exact: true }).click();
    const working = page.locator(".scm-group").filter({
      has: page.getByRole("button", { name: /^Changes\s*\d/ }),
    });
    const staged = page.locator(".scm-group").filter({
      has: page.getByRole("button", { name: /^Staged Changes\s*\d/ }),
    });
    const row = (group: typeof working) => group.getByRole("button", { name: "tracked.txt", exact: true });
    const menu = page.getByRole("menu", { name: "Source Control actions" });
    await expect(row(working)).toBeVisible({ timeout: 45_000 });
    await row(working).click({ button: "right" });
    await menu.getByRole("menuitem", { name: "Stage Changes", exact: true }).last().click();
    await expect.poll(() => git("diff", "--cached", "--name-only")).toBe("tracked.txt");
    await expect(row(staged)).toBeVisible();
    await testInfo.attach("Git staged row", { body: await page.screenshot(), contentType: "image/png" });
    await row(staged).click({ button: "right" });
    await menu.getByRole("menuitem", { name: "Unstage Changes", exact: true }).last().click();
    await expect.poll(() => git("diff", "--cached", "--name-only")).toBe("");
    await expect(row(working)).toBeVisible();
    await expect(working.getByRole("button", { name: "other.txt", exact: true })).toBeVisible();
  } finally {
    await page.evaluate(async () => {
      const fixture = await import("/tests/vscode-virtual-workbench.fixture.ts");
      for (const extensionId of ["vscode.github", "vscode.git", "vscode.git-base"])
        await fixture.removeExtension(extensionId);
    });
    rmSync(root, { recursive: true, force: true });
  }
});

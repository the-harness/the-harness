import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect } from "./fixtures.ts";

test("Git Close All Diff Editors preserves ordinary text tabs without a missing input constructor", async ({ page }) => {
  test.setTimeout(90_000);
  page.setDefaultTimeout(15_000);
  const root = mkdtempSync(join(tmpdir(), "harness-git-close-diffs-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  git("init", "-q", "-b", "main");
  writeFileSync(join(root, "tracked.txt"), "before\n");
  git("add", ".");
  git("-c", "user.name=Audit", "-c", "user.email=audit@example.invalid", "-c", "commit.gpgSign=false", "commit", "-qm", "initial");
  writeFileSync(join(root, "tracked.txt"), "after\n");
  writeFileSync(join(root, "ordinary.txt"), "ordinary text\n");
  const extensions = join(root, "extensions");
  mkdirSync(extensions);
  const builtins = "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions";
  for (const name of ["git-base", "git"])
    cpSync(join(builtins, name), join(extensions, name), { recursive: true });
  const probe = join(extensions, "close-diff-probe");
  mkdirSync(probe);
  writeFileSync(join(probe, "package.json"), JSON.stringify({
    publisher: "audit", name: "close-diff-probe", version: "1.0.0", main: "extension.cjs",
    activationEvents: ["onCommand:audit.closeGitDiffEditors"],
    contributes: { commands: [{ command: "audit.closeGitDiffEditors", title: "Audit: Close Git Diff Editors" }] },
  }));
  writeFileSync(join(probe, "extension.cjs"), `
const vscode = require('vscode');
exports.activate = context => context.subscriptions.push(vscode.commands.registerCommand('audit.closeGitDiffEditors', async () => {
  await vscode.commands.executeCommand('git.closeAllDiffEditors');
  await vscode.window.showInformationMessage('Git diff close returned');
}));
`);
  try {
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Open command palette", exact: true })).toBeVisible({ timeout: 45_000 });
    await page.evaluate(async ({ root, extensions }) =>
      (await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(
        root, extensions, true,
      ), { root, extensions });
    await page.getByRole("button", { name: "Changes", exact: true }).click();
    await page.getByRole("button", { name: "ordinary.txt", exact: true }).click();
    const ordinary = page.getByRole("tab", { name: /ordinary.txt/ });
    await expect(ordinary).toBeVisible();
    await page.getByRole("button", { name: "Open command palette", exact: true }).click();
    await page.getByRole("combobox", { name: "Search commands" }).fill(">Audit: Close Git Diff Editors");
    await page.getByRole("option", { name: "Audit: Close Git Diff Editors", exact: true }).click();
    await expect(page.getByText("Git diff close returned", { exact: true })).toBeVisible();
    await expect(ordinary).toBeVisible();
    await expect(page.getByText("Git: Right-hand side of 'instanceof' is not an object", { exact: true })).toHaveCount(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

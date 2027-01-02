import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { expect, test } from "./fixtures.ts";

const builtins = process.env.HARNESS_VSCODE_EXTENSIONS_DIR ?? process.env.HARNESS_VSCODE_BUILTINS_DIR;

test("official Git commands follow configuration and initialize and commit from the workbench", async ({ page }) => {
  test.setTimeout(90_000);
  test.skip(!builtins || !existsSync(join(builtins, "git/package.json")), "Official Git bundle required");
  const root = mkdtempSync(join(tmpdir(), "harness-git-config-"));
  try {
    writeFileSync(join(root, "note.txt"), "initial\n");
    const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Open command palette", exact: true })).toBeVisible({ timeout: 30_000 });
    await page.evaluate(async ({ root, builtins }) => {
      await (await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(root, builtins, true);
    }, { root, builtins: builtins! });
    const palette = page.getByRole("button", { name: "Open command palette", exact: true });
    await palette.click();
    await page.getByRole("combobox", { name: "Search commands" }).fill(">Git: Initialize Repository");
    const init = page.getByRole("option", { name: "Git: Initialize Repository", exact: true });
    await expect(init).toBeVisible({ timeout: 30_000 });
    await page.evaluate(async () => (await import("/tests/git-operations.fixture.ts")).setGitEnabled(false));
    await expect(init).toHaveCount(0);
    await page.evaluate(async () => (await import("/tests/git-operations.fixture.ts")).setGitEnabled(true));
    await expect(init).toBeVisible();
    await init.click();
    await page.getByRole("option").filter({ hasText: basename(root) }).click();
    await expect.poll(() => existsSync(join(root, ".git"))).toBe(true);
    git("config", "user.name", "Harness Audit");
    git("config", "user.email", "audit@example.invalid");
    git("add", "note.txt");
    await palette.click();
    await page.getByRole("combobox", { name: "Search commands" }).fill(">Git: Refresh");
    await page.getByRole("option", { name: "Git: Refresh", exact: true }).click();
    await page.getByRole("button", { name: "Changes", exact: true }).click();
    await expect(page.getByRole("button", { name: /Staged Changes/ })).toBeVisible();
    const input = page.getByRole("textbox", { name: "Commit message for Git" });
    await input.fill("Commit from normal workbench");
    await palette.click();
    await page.getByRole("combobox", { name: "Search commands" }).fill(">Git: Commit Staged");
    await page.getByRole("option", { name: "Git: Commit Staged", exact: true }).click();
    await expect.poll(() => { try { return git("log", "-1", "--format=%s"); } catch { return ""; } }).toBe("Commit from normal workbench");
    expect(git("status", "--short")).toBe("");
    await expect(input).toHaveValue("");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

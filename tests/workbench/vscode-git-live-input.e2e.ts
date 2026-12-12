import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureBrowserErrors } from "../helpers/browser-errors.ts";
import { expect, test, waitForWorkbench } from "./fixtures.ts";

const builtins = process.env.HARNESS_VSCODE_EXTENSIONS_DIR ?? process.env.HARNESS_VSCODE_BUILTINS_DIR ?? "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions";

test("official Git live branch inputs validate, regenerate, cancel, rename and create a worktree", async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  page.setDefaultTimeout(15_000);
  test.skip(!existsSync(join(builtins, "git/package.json")), "Official Git extension required");
  const fixture = realpathSync(mkdtempSync(join(tmpdir(), "harness-git-live-input-")));
  const root = join(fixture, "repo");
  const extensions = builtins;
  mkdirSync(root);
  mkdirSync(join(fixture, "destinations"));
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Git Live Input Fixture");
  git("config", "user.email", "git-live-input@example.invalid");
  git("config", "commit.gpgsign", "false");
  writeFileSync(join(root, "tracked.txt"), "initial\n");
  git("add", "tracked.txt");
  git("commit", "-qm", "initial");
  const initial = git("rev-parse", "HEAD");
  git("branch", "source");
  writeFileSync(join(root, "tracked.txt"), "latest\n");
  git("commit", "-qam", "latest");
  const latest = git("rev-parse", "HEAD");
  try {
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Open command palette", exact: true })).toBeVisible({ timeout: 45_000 });
    await page.evaluate(async ({ root, extensions }) => {
      await (await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(root, extensions, true);

    }, { root, extensions });
    console.log("Git fixture workspace", root);
    await expect.poll(() => page.evaluate(async (root) => (await import("/tests/vscode-virtual-workbench.fixture.ts")).activeHost(root), root), { timeout: 45_000 }).toBeTruthy();
    console.log("Git fixture host ready");
    await page.evaluate(async (root) => (await import("/tests/git-live-input.fixture.ts")).configure(root), root);
    await page.getByRole("button", { name: "Changes", exact: true }).click();
    const command = async (title: string) => {
      console.log(`Official Git: ${title}`);
      await page.getByText("Search commands", { exact: true }).click();
      await page.getByRole("combobox", { name: "Search commands" }).fill(`>Git: ${title}`);
      await page.getByRole("option", { name: `Git: ${title}`, exact: true }).click();
    };

    await command("Initialize Repository");
    const initialize = page.getByPlaceholder("Pick workspace folder to initialize git repo in");
    await expect(initialize).toBeVisible();
    await page.getByRole("option").filter({ hasText: root }).click();
    await expect(page.locator(".scm-provider textarea")).toBeVisible({ timeout: 15_000 });
    expect(git("rev-parse", "HEAD")).toBe(latest);
    console.log("Git fixture repository ready");
    const input = () => page.getByPlaceholder("Branch name", { exact: true });
    await command("Create Branch...");
    await expect(input()).toHaveValue(/^audit\//);
    await expect.poll(() => input().evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([6, (await input().inputValue()).length]);
    const generated = await input().inputValue();
    await page.getByRole("button", { name: "Regenerate Branch Name", exact: true }).click();
    await expect(input()).not.toHaveValue(generated);
    await expect.poll(() => input().evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([6, (await input().inputValue()).length]);
    await input().fill("main");
    await expect(page.getByText('Branch "main" already exists', { exact: true })).toBeVisible();
    await input().press("Enter");
    await expect(input()).toBeVisible();
    expect(git("branch", "--show-current")).toBe("main");
    await input().fill("invalid");
    await expect(page.getByText(/Branch name needs to match regex:/)).toBeVisible();
    await input().press("Escape");
    await expect(input()).toHaveCount(0);
    expect(git("branch", "--show-current")).toBe("main");
    await command("Create Branch...");
    await input().fill("audit/created");
    await input().press("Enter");
    await expect.poll(() => git("branch", "--show-current")).toBe("audit/created");
    expect(git("rev-parse", "HEAD")).toBe(latest);
    await command("Create Branch From...");
    await page.getByRole("option", { name: / source / }).click();
    await input().fill("audit/cancelled-from");
    await input().press("Escape");
    expect(git("branch", "--show-current")).toBe("audit/created");
    expect(git("branch", "--list", "audit/cancelled-from")).toBe("");
    await command("Create Branch From...");
    await page.getByRole("option", { name: / source / }).click();
    await input().fill("audit/from-source");
    await input().press("Enter");
    await expect.poll(() => git("branch", "--show-current")).toBe("audit/from-source");
    expect(git("rev-parse", "HEAD")).toBe(initial);
    expect(readFileSync(join(root, "tracked.txt"), "utf8")).toBe("initial\n");
    await command("Rename Branch...");
    await expect(input()).toHaveValue("audit/from-source");
    await input().fill("audit/renamed");
    await input().press("Escape");
    expect(git("branch", "--show-current")).toBe("audit/from-source");
    await command("Rename Branch...");
    await input().fill("audit/renamed");
    await input().press("Enter");
    await expect.poll(() => git("branch", "--show-current")).toBe("audit/renamed");
    expect(git("branch", "--list", "audit/from-source")).toBe("");
    await command("Create Worktree...");
    await page.getByRole("option", { name: / main / }).click();
    const path = page.getByPlaceholder("Worktree path", { exact: true });
    await expect(path).toHaveValue(join(fixture, "repo.worktrees", "main"));
    await expect.poll(() => path.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([(await path.inputValue()).length - 4, (await path.inputValue()).length]);
    await expect(page.getByRole("button", { name: "Select Worktree Destination", exact: true })).toBeVisible();
    await path.press("Escape");
    expect(git("worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
    await command("Create Worktree...");
    await page.getByRole("option", { name: / main / }).click();
    await page.getByRole("button", { name: "Select Worktree Destination", exact: true }).click();
    const folderDialog = page.getByRole("dialog").filter({ has: page.getByRole("button", { name: "Select as Worktree Destination", exact: true }) });
    await folderDialog.getByRole("option", { name: "destinations", exact: true }).click();
    await folderDialog.getByRole("button", { name: "Select as Worktree Destination", exact: true }).click();
    const destination = join(fixture, "destinations", "main");
    await expect(path).toHaveValue(destination);
    await path.press("Enter");
    await expect.poll(() => git("worktree", "list", "--porcelain")).toContain(`worktree ${destination}`);
    await expect.poll(() => existsSync(join(destination, "tracked.txt")) ? readFileSync(join(destination, "tracked.txt"), "utf8") : undefined).toBe("latest\n");
    expect(execFileSync("git", ["-C", destination, "branch", "--show-current"], { encoding: "utf8" }).trim()).toBe("main");
    await testInfo.attach("official Git live input evidence", {
      body: JSON.stringify({
        "git.branch": { status: "passed", checks: ["random name", "regenerate button", "prefix selection", "duplicate and regex validation", "cancel", "HEAD at latest commit"] },
        "git.branchFrom": { status: "passed", checks: ["cancel", "source ref selection", "HEAD and tracked file at source commit"] },
        "git.renameBranch": { status: "passed", checks: ["current name prefill", "cancel", "new branch name", "old name absent"] },
        "git.createWorktree": { status: "passed", checks: ["default path suffix and selection", "cancel without creating", "folder destination button", "real folder selection", "worktree list and tracked contents"], worktree: git("worktree", "list", "--porcelain") },
      }, null, 2),
      contentType: "application/json",
    });
    await testInfo.attach("official Git live input worktree", { body: await page.screenshot(), contentType: "image/png" });
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test("official Git bundle remains loadable in a new workspace after its repository fixture is removed", async ({ page }) => {
  test.setTimeout(60_000);
  test.skip(!existsSync(join(builtins, "git/package.json")), "Official Git extension required");
  const errors = await captureBrowserErrors(page);
  const fixture = realpathSync(mkdtempSync(join(tmpdir(), "harness-git-bundle-lifetime-")));
  const root = join(fixture, "repo");
  mkdirSync(root);
  const extensions = builtins;
  const artifacts = join(process.cwd(), "temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const evidence = mkdtempSync(join(artifacts, "git-bundle-lifetime-"));
  const probeBundle = join(evidence, "extensions");
  mkdirSync(probeBundle);
  const probe = join(probeBundle, "bundle-probe");
  mkdirSync(probe);
  writeFileSync(join(probe, "package.json"), JSON.stringify({
    publisher: "harness", name: "git-bundle-probe", version: "1.0.0", main: "entry.cjs",
    activationEvents: ["onCommand:gitBundle.inspect"],
  }));
  writeFileSync(join(probe, "entry.cjs"), `
const v = require("vscode");
exports.activate = context => context.subscriptions.push(v.commands.registerCommand("gitBundle.inspect", async () => {
  const extension = v.extensions.getExtension("vscode.git-base");
  await extension.activate();
  return { active: extension.isActive, path: extension.extensionPath };
}));
`);
  const nextRoot = mkdtempSync(join(artifacts, "git-live-input-next-workspace-"));
  try {
    await page.goto("/");
    await waitForWorkbench(page);
    await page.evaluate(async ({ root, extensions }) =>
      (await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(root, extensions, true),
      { root, extensions });
    const activeHost = (root: string) => page.evaluate(async root =>
      (await import("/tests/vscode-virtual-workbench.fixture.ts")).activeHost(root), root);
    await page.evaluate(async extensions => (await import("/tests/git-live-input.fixture.ts")).scanExtensions(extensions), probeBundle);
    await expect.poll(() => activeHost(root)).toBeTruthy();
    const beforeHost = (await activeHost(root))!;
    const inspect = (sessionId: string) => page.evaluate(async sessionId =>
      (await import("/tests/vscode-virtual-workbench.fixture.ts")).execute(sessionId, "gitBundle.inspect", []),
      sessionId) as Promise<{ active: boolean; path: string }>;
    const before = await inspect(beforeHost);
    expect(before.active).toBe(true);
    rmSync(fixture, { recursive: true, force: true });
    await page.evaluate(async root => (await import("/tests/git-live-input.fixture.ts")).newWorkspace(root), nextRoot);
    await expect.poll(() => activeHost(nextRoot)).toBeTruthy();
    const afterHost = (await activeHost(nextRoot))!;
    expect(afterHost).not.toBe(beforeHost);
    const after = await inspect(afterHost);
    expect(after).toEqual(before);
    expect(after.path).toBe(join(builtins, "git-base"));
    expect(realpathSync(after.path)).toBe(realpathSync(join(builtins, "git-base")));
    expect(existsSync(join(after.path, "package.json"))).toBe(true);
    expect(await errors()).toEqual([]);
    writeFileSync(join(evidence, "load-after-repository-cleanup.json"), JSON.stringify({
      beforeHost, afterHost, before, after, deletedRepository: !existsSync(fixture), browserErrors: await errors(),
    }, null, 2));
  } finally {
    const probeRemoved = await page.evaluate(async () => (await import("/tests/git-live-input.fixture.ts")).removeProbe());
    expect(probeRemoved).toBe(true);
    writeFileSync(join(evidence, "cleanup.json"), JSON.stringify({ probeRemoved, authoritativeGitBase: join(builtins, "git-base") }, null, 2));
    rmSync(probeBundle, { recursive: true, force: true });
    rmSync(fixture, { recursive: true, force: true });
  }
});

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

const builtins = process.env.HARNESS_VSCODE_EXTENSIONS_DIR ??
  process.env.HARNESS_VSCODE_BUILTINS_DIR ??
  "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions";

test("real Git conflict toolbar matches URI contexts and dispatches its file to the merge opener", async ({ page }, info) => {
  test.skip(!["git", "git-base", "merge-conflict"].every(name => existsSync(join(builtins, name, "package.json"))), "Requires the installed official Git extension");
  test.setTimeout(120_000);
  const root = mkdtempSync(join(tmpdir(), "harness-git-merge-entry-"));
  try {
    const repo = join(root, "repo");
    const extensions = join(root, "extensions");
    mkdirSync(repo);
    mkdirSync(extensions);
    const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
    git("init", "-qb", "main");
    git("config", "user.name", "Fixture");
    git("config", "user.email", "fixture@example.invalid");
    git("config", "commit.gpgSign", "false");
    writeFileSync(join(repo, "conflict.txt"), "before\nbase version\nafter\n");
    writeFileSync(join(repo, "control.txt"), "preserve control\n");
    git("add", ".");
    git("commit", "-qm", "base");
    git("checkout", "-qb", "incoming");
    writeFileSync(join(repo, "conflict.txt"), "before\nincoming version\nafter\n");
    git("add", ".");
    git("commit", "-qm", "incoming");
    git("checkout", "main");
    writeFileSync(join(repo, "conflict.txt"), "before\ncurrent version\nafter\n");
    git("add", ".");
    git("commit", "-qm", "current");
    try { git("merge", "incoming"); } catch {}
    const initialStatus = git("status", "--short");
    const initialText = readFileSync(join(repo, "conflict.txt"), "utf8");
    expect(initialStatus).toContain("UU conflict.txt");
    for (const name of ["git", "git-base", "merge-conflict"])
      symlinkSync(join(builtins, name), join(extensions, name));

    await page.goto("/");
    await expect(page.getByRole("button", { name: "Open command palette" })).toBeVisible({ timeout: 45_000 });
    await page.evaluate(async () => (await import("/tests/vscode-git-merge-entry.fixture.ts")).configure());
    await page.evaluate(async ({ repo, extensions }) =>
      (await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(repo, extensions, true), { repo, extensions });
    await expect.poll(() => page.evaluate(async repo =>
      (await import("/tests/vscode-virtual-workbench.fixture.ts")).activeHost(repo), repo), { timeout: 60_000 }).toBeTruthy();
    await page.getByRole("treeitem", { name: "New workspace, has actions", exact: true }).last().click();
    await page.getByRole("button", { name: "Changes", exact: true }).click();
    const mergeGroup = page.locator(".scm-group").filter({ has: page.getByRole("button", { name: /^Merge Changes\s*1/ }) });
    await expect(mergeGroup.getByRole("button", { name: "conflict.txt", exact: true })).toBeVisible({ timeout: 45_000 });
    await page.getByRole("button", { name: "Files", exact: true }).click();
    const mergeAction = page.getByRole("button", { name: "Resolve in Merge Editor", exact: true });
    await page.getByRole("treeitem", { name: /conflict\.txt/ }).first().click();
    await expect(page.locator(".file-editor-monaco:visible")).toContainText("<<<<<<< HEAD");
    await expect(mergeAction).toBeVisible({ timeout: 45_000 });
    await page.evaluate(async () => (await import("/tests/vscode-git-merge-entry.fixture.ts")).observeMergeDispatch());
    await mergeAction.click();
    const dispatch = () => page.evaluate(async () =>
      (await import("/tests/vscode-git-merge-entry.fixture.ts")).mergeDispatchSnapshot());
    await expect.poll(dispatch).toMatchObject([{
      command: "_open.mergeEditor",
      settled: true,
      options: {
        base: { scheme: "git", path: join(repo, "conflict.txt") },
        input1: { uri: { scheme: "git", path: join(repo, "conflict.txt") } },
        input2: { uri: { scheme: "git", path: join(repo, "conflict.txt") } },
        output: { scheme: "file", path: join(repo, "conflict.txt") },
      },
    }]);
    const options = (await dispatch())[0]!.options as {
      base: { query: string };
      input1: { uri: { query: string } };
      input2: { uri: { query: string } };
    };
    expect(JSON.parse(options.base.query)).toMatchObject({ path: join(repo, "conflict.txt"), ref: ":1" });
    expect(JSON.parse(options.input1.uri.query)).toMatchObject({ path: join(repo, "conflict.txt"), ref: git("rev-parse", "incoming") });
    expect(JSON.parse(options.input2.uri.query)).toMatchObject({ path: join(repo, "conflict.txt"), ref: git("rev-parse", "HEAD") });
    expect(readFileSync(join(repo, "conflict.txt"), "utf8")).toBe(initialText);
    expect(readFileSync(join(repo, "control.txt"), "utf8")).toBe("preserve control\n");
    expect(git("status", "--short")).toBe(initialStatus);
    await info.attach("real merge entry and delegated dispatch", {
      body: JSON.stringify({ root, dispatch: await dispatch(), body: await page.locator("body").innerText() }, null, 2),
      contentType: "application/json",
    });
    const cancel = page.getByRole("button", { name: "Cancel", exact: true });
    if ((await dispatch())[0]?.error) {
      await expect(cancel).toBeVisible();
      await cancel.click();
    }
    await page.getByRole("button", { name: "Files", exact: true }).click();
    await page.getByRole("treeitem", { name: /control\.txt/ }).first().click();
    await expect(page.locator(".file-editor-monaco:visible")).toContainText("preserve control");
    await expect(mergeAction).toHaveCount(0);
    await page.evaluate(async () => (await import("/tests/vscode-git-merge-entry.fixture.ts")).stopObserving());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

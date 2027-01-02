import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, waitForWorkbench } from "./fixtures.ts";

const builtins = process.env.HARNESS_VSCODE_EXTENSIONS_DIR ?? process.env.HARNESS_VSCODE_BUILTINS_DIR;

test("official Git commit editor accepts and cancels from document-scoped actions", async ({ page }) => {
  test.setTimeout(90_000);
  test.skip(!builtins || !existsSync(join(builtins, "git/package.json")), "Official Git bundle required");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "harness-git-commit-editor-")));
  let evidence: string | undefined;
  try {
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "-b", "main");
  git("config", "user.name", "Commit Editor Audit");
  git("config", "user.email", "commit-editor@example.invalid");
  git("config", "commit.gpgsign", "false");
  writeFileSync(join(root, "data.txt"), "initial\n");
  writeFileSync(join(root, "ordinary.txt"), "Ordinary document\n");
  git("add", ".");
  git("commit", "-m", "Initial fixture");
  const initial = git("rev-parse", "HEAD");
  writeFileSync(join(root, "data.txt"), "accepted change\n");
  git("add", "data.txt");
  const artifacts = resolve("temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  evidence = mkdtempSync(join(artifacts, "git-commit-editor-"));
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
  await page.goto("/");
  await waitForWorkbench(page);
  const palette = page.getByRole("button", { name: "Open command palette", exact: true });
  await expect(palette).toBeVisible({ timeout: 30_000 });
  await page.evaluate(async ({ root, builtins }) =>
    (await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(root, builtins, true),
  { root, builtins: builtins! });
  await expect.poll(() => page.evaluate(async () =>
    (await import("/tests/vscode-virtual-workbench.fixture.ts")).activeHost())).toBeTruthy();
  const openOrdinary = async () => {
    await page.evaluate(async (root) =>
      (await import("/tests/vscode-builtin-startup.fixture.ts")).openDocument(root, "ordinary.txt"), root);
  };
  const command = async (title: string) => {
    await palette.click();
    await page.getByRole("combobox", { name: "Search commands" }).fill(`>Git: ${title}`);
    await page.getByRole("option", { name: `Git: ${title}`, exact: true }).click();
  };
  const actions = page.locator(".workbench-editor-actions");
  const commitActions = page.getByRole("toolbar", { name: /COMMIT_EDITMSG actions$/ });
  const commitTab = page.locator(".workbench-tab").filter({ hasText: "COMMIT_EDITMSG" });
  const editMessage = async (text: string) => {
    await page.locator(".file-editor-monaco .view-lines:visible").click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.insertText(text);
  };
  await openOrdinary();
  await expect(actions.getByRole("button", { name: "Commit", exact: true })).toHaveCount(0);
  await expect(actions.getByRole("button", { name: "Cancel", exact: true })).toHaveCount(0);
  await expect.poll(() => page.evaluate(async (root) =>
    (await import("/tests/vscode-virtual-workbench.fixture.ts")).gitRepositoryState(root), root),
  { timeout: 30_000 }).toMatchObject({ root, groups: expect.arrayContaining([
    { id: "index", paths: expect.arrayContaining([join(root, "data.txt")]) },
  ]) });
  await command("Commit Staged");
  await expect(commitActions.getByRole("button", { name: "Commit", exact: true })).toBeVisible();
  await expect(commitActions.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
  await openOrdinary();
  await expect(actions.getByRole("button", { name: "Commit", exact: true })).toHaveCount(0);
  await expect(actions.getByRole("button", { name: "Cancel", exact: true })).toHaveCount(0);
  await commitTab.click();
  await editMessage("Accepted through the editor toolbar\n");
  await page.keyboard.press("ControlOrMeta+s");
  const messagePath = join(root, ".git", "COMMIT_EDITMSG");
  await expect.poll(() => readFileSync(messagePath, "utf8")).toBe("Accepted through the editor toolbar\n");
  await page.screenshot({ path: join(evidence, "accept.png") });
  await commitActions.getByRole("button", { name: "Commit", exact: true }).click();
  await expect(commitTab).toHaveCount(0);
  await expect.poll(() => git("log", "-1", "--format=%s")).toBe("Accepted through the editor toolbar");
  const accepted = git("rev-parse", "HEAD");
  expect(accepted).not.toBe(initial);
  expect(git("status", "--porcelain")).toBe("");
  writeFileSync(join(root, "data.txt"), "cancelled change\n");
  git("add", "data.txt");
  await command("Refresh");
  await command("Commit Staged");
  await expect(commitActions.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
  await editMessage("Discard this unsaved commit draft\n");
  await expect(page.getByText("Unsaved changes", { exact: true })).toBeVisible();
  await page.screenshot({ path: join(evidence, "cancel.png") });
  await commitActions.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(commitTab).toHaveCount(0);
  await expect.poll(() => readFileSync(messagePath, "utf8")).toBe("");
  await expect(page.getByText(/Commit operation was cancelled due to empty commit message/)).toBeVisible();
  expect(git("rev-parse", "HEAD")).toBe(accepted);
  expect(git("diff", "--cached", "--name-only")).toBe("data.txt");
  expect(git("rev-list", "--count", "HEAD")).toBe("2");
  await openOrdinary();
  await expect(actions.getByRole("button", { name: "Commit", exact: true })).toHaveCount(0);
  await expect(actions.getByRole("button", { name: "Cancel", exact: true })).toHaveCount(0);
  // #1329 reproduces this exact Monaco 0.52.2 stack on main without the Git extension.
  const upstreamCancellations = errors.filter((error) => error.startsWith("Canceled: Canceled") &&
    error.includes("Delayer.cancel") && error.includes("WordHighlighter.dispose"));
  expect(errors.filter((error) => !upstreamCancellations.includes(error))).toEqual([]);
  writeFileSync(join(evidence, "report.json"), JSON.stringify({
    root, initial, accepted, cancelledHead: git("rev-parse", "HEAD"),
    messageAfterCancel: readFileSync(messagePath, "utf8"), stagedAfterCancel: git("diff", "--cached", "--name-only"),
    ordinaryDocumentActionsHidden: true, errors, upstreamCancellations,
  }, null, 2));
  } finally {
    rmSync(root, { recursive: true, force: true });
    if (evidence) rmSync(evidence, { recursive: true, force: true });
  }
});

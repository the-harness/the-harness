import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, test } from "./fixtures.ts";

test("runs a task from the command palette before its provider has activated", async ({ page }) => {
  const artifacts = resolve("temp/artifacts");
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "lazy-task-types-"));
  const workspace = join(root, "workspace");
  const extensions = join(root, "extensions");
  try {
    await mkdir(workspace);
    for (const type of ["fixture-build", "fixture-deploy"]) {
      const folder = join(extensions, type);
      await mkdir(folder, { recursive: true });
      await writeFile(
        join(folder, "package.json"),
        JSON.stringify({
          publisher: "test",
          name: type,
          version: "1.0.0",
          main: "./index.cjs",
          contributes: { taskDefinitions: [{ type }] },
        }),
      );
      await writeFile(
        join(folder, "index.cjs"),
        `
const vscode = require("vscode");
exports.activate = ({ subscriptions }) => {
  require("node:fs").writeFileSync(${JSON.stringify(join(root, type))}, "activated");
  const type = ${JSON.stringify(type)};
  subscriptions.push(vscode.tasks.registerTaskProvider(type, {
    provideTasks: () => ["First", "Second"].map(name => new vscode.Task(
      { type }, vscode.workspace.workspaceFolders[0], name, type,
      new vscode.ProcessExecution(process.execPath, [
        "-e", "require('node:fs').writeFileSync('task-result', process.argv[1])", name,
      ]),
    )),
  }));
};
`,
      );
    }

    await page.goto("/");
    const palette = page.getByRole("button", { name: "Open command palette", exact: true });
    await expect(palette).toBeVisible();
    await page.evaluate(
      async ({ workspace, extensions }) => {
        const fixture = await import("/tests/vscode-virtual-workbench.fixture.ts");
        await fixture.scanAndOpen(workspace, extensions, true);
      },
      { workspace, extensions },
    );

    await palette.click();
    await page.getByRole("combobox", { name: "Search commands" }).fill(">Tasks: Run fixture-");
    const build = page.getByRole("option", { name: "Tasks: Run fixture-build Task", exact: true });
    await expect(build).toBeVisible();
    const deploy = page.getByRole("option", { name: "Tasks: Run fixture-deploy Task", exact: true });
    await expect(deploy).toBeVisible();
    expect(existsSync(join(root, "fixture-build"))).toBe(false);
    expect(existsSync(join(root, "fixture-deploy"))).toBe(false);

    await build.click();
    const picker = page.getByRole("dialog", { name: "Select an item" });
    await picker.getByText("Second", { exact: true }).click();
    await expect
      .poll(() => readFile(join(workspace, "task-result"), "utf8").catch(() => ""))
      .toBe("Second");
    expect(existsSync(join(root, "fixture-build"))).toBe(true);
    expect(existsSync(join(root, "fixture-deploy"))).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

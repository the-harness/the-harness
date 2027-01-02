import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { expect, test } from "./fixtures.ts";
import { openWorkbenchTerminals } from "./terminal-transport.ts";

test("selects the owning extension's terminal profile and launches its process", async ({
  page,
  request,
  baseURL,
}) => {
  const artifacts = resolve("temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "vscode-terminal-profiles-"));
  const workspace = join(root, "workspace");
  const extensions = join(root, "extensions");
  mkdirSync(workspace);
  const terminals = await openWorkbenchTerminals(baseURL!, request);
  const ids: string[] = [];
  const options = ["first", "second"].map((name) => ({
    name,
    label: `Extension profile ${name}`,
    terminalName: `${basename(root)} ${name}`,
    marker: join(root, `activated-${name}`),
  }));
  for (const option of options) {
    const folder = join(extensions, option.name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "package.json"), JSON.stringify({
      publisher: "test",
      name: option.name,
      version: "1.0.0",
      main: "./index.cjs",
      contributes: { terminal: { profiles: [{ id: "shared-profile", title: "%profile.title%" }] } },
    }));
    writeFileSync(join(folder, "package.nls.json"), JSON.stringify({
      "profile.title": option.label,
    }));
    writeFileSync(join(folder, "index.cjs"), `
const vscode = require("vscode");
const fs = require("node:fs");
exports.activate = context => {
  fs.writeFileSync(${JSON.stringify(option.marker)}, "activated");
  context.subscriptions.push(vscode.window.registerTerminalProfileProvider("shared-profile", {
    provideTerminalProfile(token) {
      if (token.isCancellationRequested) return;
      return new vscode.TerminalProfile({
        name: ${JSON.stringify(option.terminalName)},
        cwd: vscode.Uri.file(${JSON.stringify(workspace)}),
        shellPath: "/bin/sh",
        shellArgs: ["-i"],
        env: { HARNESS_PROFILE_PROBE: ${JSON.stringify(option.name)} },
      });
    },
  }));
};
`);
  }

  try {
    await page.goto("/");
    const palette = page.getByRole("button", { name: "Open command palette", exact: true });
    await expect(palette).toBeVisible();
    await page.evaluate(async ({ workspace, extensions }) => {
      const fixture = await import("/tests/vscode-virtual-workbench.fixture.ts");
      await fixture.scanAndOpen(workspace, extensions, true);
    }, { workspace, extensions });
    await expect.poll(() =>
      page.evaluate(async (workspace) =>
        (await import("/tests/vscode-virtual-workbench.fixture.ts")).activeHost(workspace),
      workspace),
    ).toBeTruthy();

    const dialog = page.getByRole("dialog").filter({
      hasText: "Select Terminal Profile",
    });
    const openPicker = async () => {
      await palette.click();
      const search = page.getByRole("combobox", { name: "Search commands", exact: true });
      await search.fill(">Terminal: Create New Terminal (With Profile)");
      await expect(
        page.getByRole("option", { name: "Terminal: Create New Terminal (With Profile)", exact: true }),
      ).toBeVisible();
      await search.press("Enter");
      await expect(dialog).toBeVisible();
    };
    await openPicker();
    for (const option of options) {
      await expect(dialog.getByText(option.label, { exact: true })).toBeVisible();
      expect(existsSync(option.marker)).toBe(false);
    }
    await dialog.getByRole("combobox").press("Escape");
    await expect(dialog).toHaveCount(0);
    for (const option of options) expect(existsSync(option.marker)).toBe(false);

    for (const option of options) {
      await openPicker();
      await dialog.getByText(option.label, { exact: true }).click();
      const findTerminal = async () =>
        (await terminals.list()).find((terminal) => terminal.title === option.terminalName);
      await expect.poll(findTerminal).toBeDefined();
      const terminal = (await findTerminal())!;
      ids.push(terminal.id);
      expect(terminal.pid).toBeGreaterThan(0);
      expect(terminal.cwd).toBe(workspace);
      const probe = `profile-${option.name}.txt`;
      await terminals.write(terminal.id, `printf '%s\\n' "$0" "$-" "$HARNESS_PROFILE_PROBE" > ${probe}\r`);
      await expect.poll(() => existsSync(join(workspace, probe))).toBe(true);
      expect(readFileSync(join(workspace, probe), "utf8").trim().split("\n")).toEqual([
        "/bin/sh", expect.stringContaining("i"), option.name,
      ]);
      await expect(page.getByText(option.terminalName, { exact: true }).first()).toBeVisible();
      expect(existsSync(option.marker)).toBe(true);
      if (option === options[0]) expect(existsSync(options[1]!.marker)).toBe(false);
    }
  } finally {
    for (const id of ids) await terminals.kill(id);
    terminals.close();
    rmSync(root, { recursive: true, force: true });
  }
});

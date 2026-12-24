import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "./fixtures.ts";

test("extension command enablement filters palette entries as context changes", async ({ page }) => {
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "command-enablement-"));
  const workspace = join(root, "workspace");
  const extensions = join(root, "extensions");
  const extension = join(extensions, "fixture");
  mkdirSync(workspace);
  mkdirSync(extension, { recursive: true });
  writeFileSync(join(extension, "package.json"), JSON.stringify({
    publisher: "test", name: "command-enablement", version: "1.0.0", main: "extension.cjs",
    activationEvents: ["*"],
    contributes: {
      commands: [
        { command: "enablement.enable", title: "Enablement probe enable" },
        { command: "enablement.disable", title: "Enablement probe disable" },
        { command: "enablement.run", title: "Enablement probe conditional", enablement: "enablement.ready" },
        { command: "enablement.never", title: "Enablement probe never", enablement: "false" },
        { command: "enablement.hidden", title: "Enablement probe hidden", enablement: "enablement.ready" },
      ],
      menus: { commandPalette: [{ command: "enablement.hidden", when: "false" }] },
    },
  }));
  writeFileSync(join(extension, "extension.cjs"), `
const v = require("vscode");
exports.activate = ({ subscriptions }) => {
  for (const [command, handler] of [
    ["enablement.enable", () => v.commands.executeCommand("setContext", "enablement.ready", true)],
    ["enablement.disable", () => v.commands.executeCommand("setContext", "enablement.ready", false)],
    ["enablement.run", () => v.window.showInformationMessage("Enabled command executed")],
    ["enablement.never", () => v.window.showErrorMessage("Disabled command executed")],
    ["enablement.hidden", () => v.window.showErrorMessage("Hidden command executed")],
  ]) subscriptions.push(v.commands.registerCommand(command, handler));
};
`);
  try {
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Open command palette", exact: true })).toBeVisible();
    await page.evaluate(async ({ workspace, extensions }) =>
      (await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(workspace, extensions, true),
      { workspace, extensions });
    await expect.poll(() => page.evaluate(async () =>
      (await import("/tests/vscode-virtual-workbench.fixture.ts")).activeHost())).toBeTruthy();
    const openPalette = async () => {
      await page.getByRole("button", { name: "Open command palette", exact: true }).click();
      await page.getByRole("combobox", { name: "Search commands" }).fill(">Enablement probe");
    };
    const option = (name: string) => page.getByRole("option", { name: `Enablement probe ${name}`, exact: true });
    await openPalette();
    await expect(option("enable")).toBeVisible();
    await expect(option("conditional")).toHaveCount(0);
    await expect(option("never")).toHaveCount(0);
    await option("enable").click();
    await openPalette();
    await expect(option("conditional")).toBeVisible();
    await expect(option("hidden")).toHaveCount(0);
    await option("conditional").click();
    await expect(page.getByText("Enabled command executed", { exact: true })).toBeVisible();
    await openPalette();
    await option("disable").click();
    await openPalette();
    await expect(option("conditional")).toHaveCount(0);
    await expect(option("never")).toHaveCount(0);
    await expect(option("hidden")).toHaveCount(0);
    await expect(page.getByText("Disabled command executed", { exact: true })).toHaveCount(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "./fixtures.ts";

test("extension live picker preserves query, item identity and lifecycle through updates", async ({ page }) => {
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "vscode-live-picker-"));
  const workspace = join(root, "workspace");
  const extensions = join(root, "extensions");
  const extension = join(extensions, "live-picker");
  mkdirSync(workspace);
  mkdirSync(extension, { recursive: true });
  writeFileSync(join(extension, "package.json"), JSON.stringify({
    name: "live-picker", publisher: "test", version: "1.0.0", main: "extension.cjs",
    activationEvents: ["onCommand:livePicker.open"],
  }));
  writeFileSync(join(extension, "extension.cjs"), `
const vscode = require("vscode");
exports.activate = ({ subscriptions }) => {
  let picker;
  const events = [];
  const first = { label: "First", alwaysShow: true };
  const second = { label: "Second", alwaysShow: true };
  second.payload = second;
  const button = { iconPath: new vscode.ThemeIcon("globe"), tooltip: "Change scope" };
  const itemButton = { iconPath: new vscode.ThemeIcon("gear"), tooltip: "Configure repository" };
  second.buttons = [itemButton];
  const identity = items => items.map(item => item === first ? 1 : item === second ? 2 : 0);
  const commands = {
    open() {
      picker = vscode.window.createQuickPick();
      subscriptions.push(picker);
      picker.title = "Live repository picker";
      picker.placeholder = "Repository query";
      picker.ignoreFocusOut = true;
      picker.value = "initial";
      picker.buttons = [button];
      const receiver = { marker: "bound" };
      picker.onDidChangeValue(function(value) { events.push(["value", value, this.marker]); }, receiver, subscriptions);
      picker.onDidChangeActive(items => events.push(["active", identity(items)]));
      picker.onDidChangeSelection(items => events.push(["selection", identity(items)]));
      picker.onDidAccept(() => {
        events.push(["accept", identity(picker.selectedItems), picker.selectedItems[0]?.payload === second]);
        picker.items = [{ label: "Already exists", alwaysShow: true }, second];
      });
      picker.onDidHide(() => events.push(["hide"]));
      picker.onDidTriggerButton(item => events.push(["button", item === button]));
      picker.onDidTriggerItemButton(event => events.push(["itemButton", event.item === second, event.button === itemButton]));
      picker.show();
      picker.busy = true;
    },
    update() {
      picker.items = [{ label: "Repositories", kind: vscode.QuickPickItemKind.Separator }, first, second];
      picker.activeItems = [second];
      picker.busy = false;
    },
    snapshots() {
      const items = [first, second]; picker.items = items; items.reverse();
      const active = [second]; picker.activeItems = active; active.length = 0;
      const selected = [second]; picker.selectedItems = selected; selected.length = 0;
      const buttons = [button]; picker.buttons = buttons; buttons.length = 0;
      picker.value = "scripted"; picker.value = "scripted";
      return { items: identity(picker.items), active: identity(picker.activeItems), selected: identity(picker.selectedItems), buttons: picker.buttons.length, values: events.filter(event => event[0] === "value" && event[1] === "scripted").length };
    },
    multiple() {
      picker.items = [first, second];
      picker.canSelectMany = true;
      picker.selectedItems = [second];
    },
    disable(value) { picker.enabled = !value; },
    hide() { picker.hide(); },
    show() { picker.show(); },
    dispose() { picker.dispose(); picker.items = [{label: "Late update"}]; picker.show(); },
    replace() { return vscode.window.showQuickPick(["Replacement"], {title: "One shot replacement"}); },
    cancelWithDispose() {
      const source = vscode.window.createQuickPick();
      source.title = "Dispose during hide";
      source.items = [first, second];
      source.onDidHide(() => source.dispose());
      return new Promise(resolve => {
        source.onDidHide(() => resolve("cancelled"));
        source.show();
      });
    },
    state() { return { events, value: picker.value, selected: identity(picker.selectedItems) }; },
  };
  for (const [name, handler] of Object.entries(commands))
    subscriptions.push(vscode.commands.registerCommand("livePicker." + name, handler));
};
`);
  try {
    await page.goto("/");
    await expect(page.getByText("Search commands", { exact: true })).toBeVisible();
    await page.keyboard.press("ControlOrMeta+n");
    await page.evaluate(async ({workspace, extensions}) =>
      (await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(workspace, extensions),
      {workspace, extensions});
    const host = () => page.evaluate(async () =>
      (await import("/tests/vscode-virtual-workbench.fixture.ts")).activeHost());
    await expect.poll(host).toBeTruthy();
    const sessionId = (await host())!;
    const execute = (command: string, args: unknown[] = []) => page.evaluate(
      async ({sessionId, command, args}) => (await import("/tests/vscode-virtual-workbench.fixture.ts")).execute(sessionId, "livePicker." + command, args),
      {sessionId, command, args});
    const state = () => execute("state");
    const dialog = page.getByRole("dialog");
    const field = dialog.getByRole("combobox");
    await execute("open");
    await expect(field).toHaveValue("initial");
    await expect(field).toHaveAttribute("placeholder", "Repository query");
    expect(await execute("snapshots")).toEqual({items: [1, 2], active: [2], selected: [2], buttons: 1, values: 1});
    await expect(field).toHaveValue("scripted");
    await field.fill("typed repository");
    await expect.poll(state).toMatchObject({value: "typed repository", events: expect.arrayContaining([["value", "typed repository", "bound"]])});
    await execute("update");
    await expect(field).toHaveValue("typed repository");
    await expect(dialog.getByText("Second", {exact:true})).toBeVisible();
    await expect(dialog.getByRole("option", {name: "Second"})).toHaveAttribute("aria-selected", "true");
    await dialog.getByRole("button", {name: "Configure repository"}).click();
    await expect.poll(state).toMatchObject({events: expect.arrayContaining([["itemButton", true, true]])});
    expect((await state() as { events: unknown[][] }).events.some(event => event[0] === "accept")).toBe(false);
    await field.press("Enter");
    await expect.poll(state).toMatchObject({events: expect.arrayContaining([["accept", [2], true]])});
    await expect(dialog.getByText("Already exists", {exact:true})).toBeVisible();
    await expect(field).toHaveValue("typed repository");
    await dialog.getByRole("button", {name: "Change scope"}).click();
    await expect.poll(state).toMatchObject({events: expect.arrayContaining([["button", true]])});
    await execute("disable", [true]);
    await expect(field).toBeDisabled();
    await execute("disable", [false]);
    await expect(field).toBeEnabled();
    await execute("multiple");
    await expect(dialog.getByRole("checkbox", {name: "Second", exact:true})).toBeChecked();
    await dialog.getByRole("checkbox", {name: "First", exact:true}).check();
    await expect.poll(state).toMatchObject({selected: [1, 2]});
    await execute("hide");
    await expect(dialog).toHaveCount(0);
    await expect.poll(state).toMatchObject({events: expect.arrayContaining([["hide"]])});
    await execute("show");
    await expect(field).toHaveValue("typed repository");
    const replacement = execute("replace");
    await expect(dialog.getByText("One shot replacement", {exact:true})).toBeVisible();
    await execute("dispose");
    await expect(dialog.getByText("One shot replacement", {exact:true})).toBeVisible();
    await dialog.getByRole("option", {name: "Replacement"}).click();
    expect(await replacement).toBe("Replacement");
    await expect(dialog).toHaveCount(0);
    for (let index = 0; index < 2; index++) {
      const cancelled = execute("cancelWithDispose");
      await expect(dialog).toContainText("Dispose during hide");
      await field.fill("Second");
      await field.press("Escape");
      expect(await cancelled).toBe("cancelled");
      await expect(dialog).toHaveCount(0);
    }
    await expect(page.getByRole("alert").filter({hasText: "Extension host:"})).toHaveCount(0);
  } finally {
    rmSync(root, {recursive:true, force:true});
  }
});

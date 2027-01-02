import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "./fixtures.ts";

test("extension live text input validates, preserves selection and dispatches owned actions", async ({ page }) => {
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "vscode-live-input-"));
  const workspace = join(root, "workspace");
  const extensions = join(root, "extensions");
  const extension = join(extensions, "live-input");
  mkdirSync(workspace);
  mkdirSync(extension, { recursive: true });
  writeFileSync(join(extension, "package.json"), JSON.stringify({
    name: "live-input", publisher: "test", version: "1.0.0", main: "extension.cjs",
    activationEvents: ["onCommand:liveInput.open"],
  }));
  writeFileSync(join(extension, "extension.cjs"), `
const vscode = require("vscode");
exports.activate = ({ subscriptions }) => {
  let input;
  const events = [];
  const header = { iconPath: new vscode.ThemeIcon("globe"), tooltip: "Header action" };
  const after = { iconPath: new vscode.ThemeIcon("folder"), tooltip: "After field action", location: vscode.QuickInputButtonLocation.Inline };
  const inside = { iconPath: new vscode.ThemeIcon("refresh"), tooltip: "In field action", location: vscode.QuickInputButtonLocation.Input };
  const commands = {
    open() {
      input = vscode.window.createInputBox(); subscriptions.push(input);
      input.title = "Branch input"; input.placeholder = "Branch name";
      input.prompt = "Provide a branch"; input.ignoreFocusOut = true;
      input.value = "prefix-old"; input.valueSelection = [7, 10];
      const actions = [header, after, inside]; input.buttons = actions; actions.reverse();
      input.onDidChangeValue(function(value) {
        events.push(["value", value, this.marker]);
        input.validationMessage = value === "bad" ? "Invalid branch" : value === "warn"
          ? {message:"Warning branch",severity:vscode.InputBoxValidationSeverity.Warning}
          : value === "info" ? {message:"Info branch",severity:vscode.InputBoxValidationSeverity.Info} : undefined;
      }, {marker:"bound"}, subscriptions);
      input.onDidAccept(() => events.push(["accept", input.value]));
      input.onDidHide(() => events.push(["hide"]));
      input.onDidTriggerButton(button => events.push(["action", button === header ? "header" : button === after ? "after" : button === inside ? "inside" : "wrong"]));
      input.show();
      return [vscode.QuickInputButtonLocation.Title, vscode.QuickInputButtonLocation.Inline, vscode.QuickInputButtonLocation.Input];
    },
    decorate() { input.title = "Asynchronous decoration"; input.prompt = "Updated prompt"; input.busy = true; },
    select() { const range = [0, 6]; input.valueSelection = range; range[1] = 0; input.value = "newname"; input.busy = false; },
    flags(disabled, password) { input.enabled = !disabled; input.password = password; },
    hide() { input.hide(); }, show() { input.show(); },
    dispose() { input.dispose(); input.value = "late"; input.show(); },
    state() { return {events, value:input.value, selection:input.valueSelection, actions:input.buttons.map(button=>button.tooltip)}; },
    replace() { return vscode.window.showInputBox({title:"One-shot replacement"}); },
    cancelWithDispose() {
      const source = vscode.window.createInputBox(); source.title = "Dispose during input hide";
      source.onDidHide(() => source.dispose());
      return new Promise(resolve => { source.onDidHide(() => resolve("cancelled")); source.show(); });
    },
  };
  for (const [name, handler] of Object.entries(commands))
    subscriptions.push(vscode.commands.registerCommand("liveInput." + name, handler));
};
`);
  try {
    await page.goto("/");
    await expect(page.getByText("Search commands", { exact: true })).toBeVisible();
    await page.keyboard.press("ControlOrMeta+n");
    await page.evaluate(async ({ workspace, extensions }) =>
      (await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(workspace, extensions),
      { workspace, extensions });
    const host = () => page.evaluate(async () =>
      (await import("/tests/vscode-virtual-workbench.fixture.ts")).activeHost());
    await expect.poll(host).toBeTruthy();
    const sessionId = (await host())!;
    const execute = (command: string, args: unknown[] = []) => page.evaluate(
      async ({ sessionId, command, args }) => (await import("/tests/vscode-virtual-workbench.fixture.ts")).execute(sessionId, "liveInput." + command, args),
      { sessionId, command, args });
    const state = () => execute("state");
    const dialog = page.getByRole("dialog");
    const field = dialog.getByRole("textbox");
    const selection = () => field.evaluate(element => {
      const input = element as HTMLInputElement;
      return [input.selectionStart, input.selectionEnd];
    });
    expect(await execute("open")).toEqual([1, 2, 3]);
    await expect(field).toHaveValue("prefix-old");
    await expect(field).toHaveAttribute("placeholder", "Branch name");
    await expect.poll(selection).toEqual([7, 10]);
    for (const [value, message] of [["bad", "Invalid branch"], ["warn", "Warning branch"], ["info", "Info branch"]]) {
      await field.fill(value!);
      await expect(dialog.getByRole("status")).toHaveText(message!);
      await field.press("Enter");
      if (value === "bad") {
        expect((await state() as {events: unknown[][]}).events.some(event => event[0] === "accept")).toBe(false);
      } else {
        await expect.poll(state).toMatchObject({events:expect.arrayContaining([["accept", value]])});
      }
      await expect(dialog).toBeVisible();
    }
    await field.fill("good");
    await expect(dialog.getByRole("status")).toContainText("Provide a branch");
    await field.evaluate(element => (element as HTMLInputElement).setSelectionRange(2, 2));
    await execute("decorate");
    await expect(dialog).toContainText("Asynchronous decoration");
    await expect(dialog.getByRole("progressbar")).toBeVisible();
    await expect(field).toHaveValue("good");
    expect(await selection()).toEqual([2, 2]);
    await expect.poll(state).toMatchObject({events:expect.arrayContaining([["value", "good", "bound"]])});
    await execute("select");
    await expect(field).toHaveValue("newname");
    await expect.poll(selection).toEqual([0, 6]);
    await expect(dialog.getByRole("progressbar")).toHaveCount(0);
    for (const [name, id] of [["Header action", "header"], ["After field action", "after"], ["In field action", "inside"]]) {
      await dialog.getByRole("button", {name, exact:true}).click();
      await expect.poll(state).toMatchObject({events:expect.arrayContaining([["action", id]])});
    }
    expect((await state() as {events: unknown[][]}).events.filter(event => event[0] === "accept")).toHaveLength(2);
    await execute("flags", [true, false]);
    await expect(field).toBeDisabled();
    await execute("flags", [false, true]);
    await expect(dialog.locator('input[type="password"]')).toHaveValue("newname");
    await execute("flags", [false, false]);
    await execute("hide");
    await expect(dialog).toHaveCount(0);
    await execute("show");
    await expect(field).toHaveValue("newname");
    await field.press("Enter");
    await expect.poll(state).toMatchObject({events:expect.arrayContaining([["accept", "newname"]])});
    const replacement = execute("replace");
    await expect(dialog).toContainText("One-shot replacement");
    await execute("dispose");
    await expect(dialog).toContainText("One-shot replacement");
    await field.fill("one-shot result"); await field.press("Enter");
    expect(await replacement).toBe("one-shot result");
    for (let index = 0; index < 2; index++) {
      const cancelled = execute("cancelWithDispose");
      await expect(dialog).toContainText("Dispose during input hide");
      await field.press("Escape");
      expect(await cancelled).toBe("cancelled");
    }
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("alert").filter({hasText:"Extension host:"})).toHaveCount(0);
  } finally {
    rmSync(root, {recursive:true, force:true});
  }
});

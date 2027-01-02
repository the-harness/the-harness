import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "./fixtures.ts";

test.use({ screenshot: "only-on-failure" });

const builtins = process.env.HARNESS_VSCODE_BUILTINS_DIR ?? "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions";

async function prepare(page: Page) {
  test.skip(!existsSync(join(builtins, "ms-vscode.js-debug/package.json")), "Official JavaScript debugger is not installed");
  test.setTimeout(90_000);
  const artifacts = join(process.cwd(), "temp/artifacts");
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "inputbox-audit-official-"));
  const extensions = join(root, "extensions");
  mkdirSync(extensions);
  for (const id of ["javascript", "ms-vscode.js-debug"]) cpSync(join(builtins, id), join(extensions, id), { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "official-live-input", main: "app.js" }));
  writeFileSync(join(root, "app.js"), 'let value = 0; setInterval(() => { value += Math.sqrt(value + 42); }, 10);\n');
  const probe = join(extensions, "input-observer");
  mkdirSync(probe);
  writeFileSync(join(probe, "package.json"), JSON.stringify({ publisher: "harness", name: "input-observer", version: "1.0.0", main: "entry.cjs", activationEvents: ["onStartupFinished"] }));
  writeFileSync(join(probe, "entry.cjs"), `
const v = require('vscode'), fs = require('node:fs');
const record = value => fs.appendFileSync(${JSON.stringify(join(root, "events.jsonl"))}, JSON.stringify({ time: Date.now(), ...value }) + '\\n');
exports.activate = async context => {
  context.subscriptions.push(v.debug.registerDebugAdapterTrackerFactory('*', { createDebugAdapterTracker: session => ({ onWillReceiveMessage: message => {
    if (['startProfile', 'stopProfile', 'setCustomBreakpoints'].includes(message.command)) record({ command: message.command, args: message.arguments });
  } }) }));
  context.subscriptions.push(v.commands.registerCommand('inputAudit.startNode', () => v.debug.startDebugging(v.workspace.workspaceFolders[0], { type: 'pwa-node', name: 'Isolated duration input', request: 'launch', program: ${JSON.stringify(join(root, "app.js"))}, runtimeExecutable: process.execPath, console: 'internalConsole' })));
  context.subscriptions.push(v.commands.registerCommand('inputAudit.targetReady', () => Boolean(v.debug.activeDebugSession?.configuration.__pendingTargetId)));
  context.subscriptions.push(v.commands.registerCommand('inputAudit.profileComplete', value => {
    fs.writeFileSync(${JSON.stringify(join(root, "completed-profile.json"))}, value.contents); record({ profileComplete: value.basename });
  }));
  context.subscriptions.push(v.commands.registerCommand('inputAudit.profile', () => {
    record({ manifestCommand: 'extension.js-debug.startProfile' });
    void v.commands.executeCommand('extension.js-debug.startProfile', { onCompleteCommand: 'inputAudit.profileComplete' }).catch(error => record({ error: String(error.stack || error) }));
  }));
  context.subscriptions.push(v.commands.registerCommand('inputAudit.cleanup', () => v.debug.stopDebugging()));
  await v.extensions.getExtension('ms-vscode.js-debug').activate();
};
`);
  page.on("pageerror", error => writeFileSync(join(root, "browser-error.txt"), error.stack ?? error.message));
  await page.goto("/");
  await page.getByText("Search commands", { exact: true }).waitFor();
  await page.evaluate(async ({ root, extensions }) => (await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(root, extensions, true), { root, extensions });
  await page.waitForFunction(async root => Boolean((await import("/tests/vscode-virtual-workbench.fixture.ts")).activeHost(root)), root);
  const execute = (command: string, args: unknown[] = []) => page.evaluate(async ({ command, args }) => {
    const fixture = await import("/tests/vscode-virtual-workbench.fixture.ts");
    return fixture.execute(fixture.activeHost()!, command, args);
  }, { command, args });
  await expect.poll(() => execute("inputAudit.cleanup").then(() => true).catch(() => false)).toBe(true);
  const save = async (name: string) => {
    writeFileSync(join(root, name + ".txt"), await page.locator("body").ariaSnapshot());
    await page.screenshot({ path: join(root, name + ".png") });
  };
  console.log("INPUT_AUDIT_ROOT", root);
  return { root, execute, save };
}

test("official performance profile duration validates and accepts real native input with an isolated Node target", async ({ page }) => {
  const audit = await prepare(page);
  try {
    expect(await audit.execute("inputAudit.startNode")).toBe(true);
    await expect.poll(() => audit.execute("inputAudit.targetReady"), { timeout: 15_000 }).toBe(true);
    await page.getByRole("button", { name: "Open command palette", exact: true }).click();
    await page.getByRole("combobox", { name: "Search commands", exact: true }).fill(">Take Performance Profile");
    await audit.save("profile-normal-entry-availability");
    console.log("PROFILE_NORMAL_ENTRY_OPTIONS", await page.getByRole("option").allTextContents());
    await page.keyboard.press("Escape");
    // Session UI contexts are outside the input contract; this calls the exact official command.
    await audit.execute("inputAudit.profile");
    await page.getByRole("option").filter({ hasText: "CPU Profile" }).first().click();
    await page.getByRole("option").filter({ hasText: "Duration" }).first().click();
    const input = page.getByRole("textbox", { name: "Duration of Profile", exact: true });
    await expect(input).toBeVisible();
    await input.fill("0");
    await expect(page.getByText("Please enter a number greater than 1", { exact: true })).toBeVisible();
    await input.press("Enter");
    await expect(input).toBeVisible();
    expect(existsSync(join(audit.root, "completed-profile.json"))).toBe(false);
    await audit.save("profile-duration-invalid");
    await input.fill("1");
    await expect(page.getByText("Please enter a number greater than 1", { exact: true })).toHaveCount(0);
    await input.press("Enter");
    await expect(input).toHaveCount(0);
    await expect.poll(() => existsSync(join(audit.root, "completed-profile.json")), { timeout: 20_000 }).toBe(true);
    const profile = JSON.parse(readFileSync(join(audit.root, "completed-profile.json"), "utf8"));
    expect(profile.nodes.length).toBeGreaterThan(0);
    expect(profile.samples.length).toBeGreaterThan(0);
    const events = readFileSync(join(audit.root, "events.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
    expect(events.some(event => event.command === "startProfile" && event.args.type === "cpu")).toBe(true);
    expect(events.some(event => event.command === "stopProfile")).toBe(true);
    await audit.save("profile-duration-produced-real-samples");
  } finally {
    await audit.execute("inputAudit.cleanup");
    rmSync(audit.root, { recursive: true, force: true });
  }
});

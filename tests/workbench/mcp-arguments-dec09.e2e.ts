import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "./fixtures.ts";

async function openEditor(page: Page) {
  await page.goto("/tests/mcp-arguments-dec09.fixture.html");
  await page.getByRole("button", { name: "Edit server", exact: true }).click();
  await page.getByRole("radio", { name: "Stdio", exact: true }).click();
  await page.getByRole("textbox", { name: "Command", exact: true }).fill("node");
}

async function capture(page: Page, name: string) {
  const directory = `temp/artifacts/mcp-arguments-dec09/${process.env.UX_BEFORE ? "before" : "after"}`;
  mkdirSync(directory, { recursive: true });
  await page.screenshot({ path: `${directory}/${name}.png`, animations: "disabled" });
}

async function pasteCommand(page: Page, text: string) {
  await page.getByRole("textbox", { name: "Command", exact: true }).evaluate((input, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text", text);
    input.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  }, text);
}

async function submitted(page: Page) {
  await page.getByRole("button", { name: "Test Connection", exact: true }).click();
  return JSON.parse(await page.getByRole("status", { name: "Submitted configuration" }).textContent() || "{}");
}

test("MCP arguments join quoted segments next to option names", async ({ page }) => {
  await openEditor(page);
  await page.getByRole("textbox", { name: "Arguments", exact: true }).fill('--directory="folder name" --prefix=\'with spaces\' "pre"suffix prefix"mid"suffix');
  const configuration = await submitted(page);
  await capture(page, "quoted-argument-segments");
  expect(configuration.args).toEqual(["--directory=folder name", "--prefix=with spaces", "presuffix", "prefixmidsuffix"]);
});

test("MCP command paste joins quoted option values", async ({ page }) => {
  await openEditor(page);
  await pasteCommand(page, 'node --directory="folder name" --prefix=\'with spaces\'');
  const configuration = await submitted(page);
  await capture(page, "quoted-command-paste");
  expect(configuration).toMatchObject({ command: "node", args: ["--directory=folder name", "--prefix=with spaces"] });
});

for (const quote of ['"', "'"]) {
  test(`MCP reports an unclosed ${quote === '"' ? "double" : "single"} quoted argument`, async ({ page }) => {
    await openEditor(page);
    const args = page.getByRole("textbox", { name: "Arguments", exact: true });
    await args.fill(`--directory=${quote}folder name`);
    await page.getByRole("button", { name: "Test Connection", exact: true }).click();
    await capture(page, `unclosed-${quote === '"' ? "double" : "single"}-quote`);
    await expect(page.getByRole("alert").last()).toContainText("Close the quoted argument");
    await expect(args).toHaveValue(`--directory=${quote}folder name`);
    await expect(page.getByRole("status", { name: "Submitted configuration" })).toHaveText("");
    await page.getByRole("button", { name: "Save Changes", exact: true }).click();
    await expect(page.getByRole("alert").last()).toContainText("Close the quoted argument");
    await expect(page.getByRole("status", { name: "Submitted configuration" })).toHaveText("");
  });
}

test("MCP command paste reports unclosed quotes and preserves the current draft", async ({ page }) => {
  await openEditor(page);
  await pasteCommand(page, 'node --directory="folder name');
  await capture(page, "unclosed-command-paste");
  await expect(page.getByRole("alert").last()).toContainText("Close the quoted argument");
  await expect(page.getByRole("textbox", { name: "Command", exact: true })).toHaveValue("node");
  await expect(page.getByRole("textbox", { name: "Arguments", exact: true })).toHaveValue("");
});

test("MCP validates quoted command paste even without arguments", async ({ page }) => {
  await openEditor(page);
  await pasteCommand(page, 'node"');
  await expect(page.getByRole("alert").last()).toContainText("Close the quoted argument");
  await expect(page.getByRole("textbox", { name: "Command", exact: true })).toHaveValue("node");
});

test("MCP arguments preserve empty words and adjacent empty quoted segments", async ({ page }) => {
  await openEditor(page);
  await page.getByRole("textbox", { name: "Arguments", exact: true }).fill('  "" \'\' pre""post "spaced value"  ');
  expect((await submitted(page)).args).toEqual(["", "", "prepost", "spaced value"]);
});

test("MCP arguments preserve Windows paths and the existing backslash escapes", async ({ page }) => {
  await openEditor(page);
  await page.getByRole("textbox", { name: "Arguments", exact: true }).fill(String.raw`C:\servers\tool.js "C:\Program Files\server.js" \\\\server\share`);
  expect((await submitted(page)).args).toEqual([String.raw`C:\servers\tool.js`, String.raw`C:\Program Files\server.js`, String.raw`\\server\share`]);
});

test("MCP arguments preserve escaped literal quotes in bare and quoted words", async ({ page }) => {
  await openEditor(page);
  await page.getByRole("textbox", { name: "Arguments", exact: true }).fill(String.raw`\"literal\" "say \"hello\"" 'it\'s'`);
  expect((await submitted(page)).args).toEqual(['"literal"', 'say "hello"', "it's"]);
});

test("MCP JSON argument arrays keep literal quotes and backslashes through Form and JSON", async ({ page }) => {
  await openEditor(page);
  const args = ["", String.raw`\\server\share`, '"literal"', String.raw`C:\temp\file`];
  await page.getByRole("textbox", { name: "Arguments", exact: true }).fill(JSON.stringify(args));
  expect((await submitted(page)).args).toEqual(args);
  await page.getByRole("tab", { name: "JSON", exact: true }).click();
  await page.getByRole("tab", { name: "Form", exact: true }).click();
  expect((await submitted(page)).args).toEqual(args);
});

test("MCP paste supports quoted executable paths and empty arguments", async ({ page }) => {
  await openEditor(page);
  await pasteCommand(page, String.raw`"C:\Program Files\node.exe" --directory="folder name" ""`);
  expect(await submitted(page)).toMatchObject({ command: String.raw`C:\Program Files\node.exe`, args: ["--directory=folder name", ""] });
});

test("MCP malformed JSON argument arrays keep their JSON validation error", async ({ page }) => {
  await openEditor(page);
  await page.getByRole("textbox", { name: "Arguments", exact: true }).fill('["unfinished"');
  await page.getByRole("button", { name: "Test Connection", exact: true }).click();
  await expect(page.getByRole("alert").last()).toContainText("Arguments must be a JSON array of strings.");
  await expect(page.getByRole("status", { name: "Submitted configuration" })).toHaveText("");
});

import { existsSync, mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { captureBrowserErrors } from "../helpers/browser-errors.ts";
import { expect, test } from "./fixtures.ts";

test("first extension commands run before UI registration and retain their workspace across activation", async ({ page }) => {
  test.setTimeout(60_000);
  const browserErrors = await captureBrowserErrors(page);
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "lazy-command-"));
  const workspaceA = join(root, "workspace-a");
  const workspaceB = join(root, "workspace-b");
  const extensions = join(root, "extensions");
  for (const folder of [workspaceA, workspaceB, extensions]) mkdirSync(folder);
  const extension = join(extensions, "immediate");
  mkdirSync(extension);
  writeFileSync(join(extension, "package.json"), JSON.stringify({
    publisher: "harness", name: "lazy-immediate", version: "1.0.0", main: "entry.cjs",
    contributes: { commands: [{ command: "lazyProbe.first", title: "Run first workspace command" }] },
  }));
  writeFileSync(join(extension, "entry.cjs"), `
const vscode = require("vscode");
const fs = require("node:fs");
const path = require("node:path");
exports.activate = context => {
  const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
  context.subscriptions.push(vscode.commands.registerCommand("lazyProbe.first", (...args) => {
    const result = { root, args };
    fs.appendFileSync(path.join(root,"invocations.jsonl"), JSON.stringify(result)+"\\n");
    return result;
  }));
  context.subscriptions.push(vscode.commands.registerCommand("lazyProbe.error", () => {
    throw new Error("Expected extension failure");
  }));
};
`);
  const delayed = join(extensions, "delayed");
  mkdirSync(delayed);
  writeFileSync(join(delayed, "package.json"), JSON.stringify({
    publisher: "harness", name: "lazy-delayed", version: "1.0.0", main: "entry.cjs",
    contributes: { commands: [{ command: "lazyProbe.delayed", title: "Run delayed workspace command" }] },
  }));
  writeFileSync(join(delayed, "entry.cjs"), `
const vscode = require("vscode");
const fs = require("node:fs");
const path = require("node:path");
exports.activate = async context => {
  const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
  if (fs.existsSync(path.join(root,"wait-activation"))) {
    await new Promise(resolve => {
      const watcher = fs.watch(root, (_event,file) => {
        if (String(file) === "release-activation" && fs.existsSync(path.join(root,"release-activation"))) {
          watcher.close(); resolve();
        }
      });
      context.subscriptions.push({dispose:()=>watcher.close()});
      fs.writeFileSync(path.join(root,"activation-started.json"), JSON.stringify({root}));
    });
  }
  context.subscriptions.push(vscode.commands.registerCommand("lazyProbe.delayed", (...args) => ({root,args})));
};
`);
  const call = (method: string, args: unknown[] = []) => page.evaluate(async ({ method, args }) => {
    const fixture = await import("/tests/vscode-server-ready.fixture.ts") as unknown as Record<string, (...args: unknown[]) => unknown>;
    return fixture[method]!(...args);
  }, { method, args });
  const activeHost = (root: string) => page.evaluate(async root =>
    (await import("/tests/vscode-virtual-workbench.fixture.ts")).activeHost(root), root);
  const report: Record<string, unknown> = {};
  try {
    await page.goto("/");
    await expect(page.getByText("Search commands", { exact: true })).toBeVisible();
    await page.evaluate(async ({ root, extensions }) =>
      (await import("/tests/vscode-virtual-workbench.fixture.ts")).scanAndOpen(root, extensions, true),
      { root: workspaceA, extensions });
    await expect.poll(() => activeHost(workspaceA)).toBeTruthy();
    const stateA = await call("state") as { currentSessionId: string };
    const holdA = await call("holdRegistrations", ["lazyProbe."]) as string;
    await page.getByRole("button", { name: "Open command palette", exact: true }).click();
    await page.getByRole("combobox", { name: "Search commands" }).fill(">Run first workspace command");
    await page.getByRole("option", { name: "Run first workspace command", exact: true }).click();
    await expect.poll(() => call("registrationState", [holdA])).toMatchObject({seen: expect.arrayContaining(["lazyProbe.first"])});
    report.delayedProjection = await call("registrationState", [holdA]);
    expect(await call("hasCommand", ["lazyProbe.first"])).toBe(false);
    await expect.poll(() => existsSync(join(workspaceA, "invocations.jsonl"))).toBe(true);
    report.firstPalette = JSON.parse(readFileSync(join(workspaceA, "invocations.jsonl"), "utf8"));
    expect(report.firstPalette).toEqual({ root: workspaceA, args: [] });
    await call("releaseRegistrations", [holdA]);
    const sessionB = await call("newWorkspace", [workspaceB]) as string;
    await expect.poll(() => activeHost(workspaceB)).toBeTruthy();
    const holdB = await call("holdRegistrations", ["lazyProbe."]) as string;
    const args = ["first in B", { nested: [1, true] }];
    report.firstB = await call("execute", ["lazyProbe.first", args]);
    expect(report.firstB).toEqual({ root: workspaceB, args });
    expect(await call("hasCommand", ["lazyProbe.first"])).toBe(false);
    await expect(call("execute", ["lazyProbe.error"])).rejects.toThrow("Expected extension failure");
    await call("releaseRegistrations", [holdB]);
    await expect.poll(() => call("hasCommand", ["lazyProbe.first"])).toBe(true);
    report.registeredB = await call("execute", ["lazyProbe.first", ["registered B"]]);
    expect(report.registeredB).toEqual({ root: workspaceB, args: ["registered B"] });
    await expect(call("execute", ["lazyProbe.error"])).rejects.toThrow("Expected extension failure");
    await call("selectSession", [stateA.currentSessionId]);
    await expect.poll(() => activeHost(workspaceA)).toBeTruthy();
    writeFileSync(join(workspaceA, "wait-activation"), "");
    const pendingA = await call("begin", ["lazyProbe.delayed", ["captured A"]]) as string;
    await expect.poll(() => existsSync(join(workspaceA, "activation-started.json"))).toBe(true);
    await call("selectSession", [sessionB]);
    await expect.poll(() => activeHost(workspaceB)).toBeTruthy();
    report.delayedB = await call("execute", ["lazyProbe.delayed", ["active B"]]);
    expect(report.delayedB).toEqual({ root: workspaceB, args: ["active B"] });
    await expect.poll(() => call("hasCommand", ["lazyProbe.delayed"])).toBe(true);
    writeFileSync(join(workspaceA, "release-activation"), "");
    await expect.poll(() => call("result", [pendingA])).toMatchObject({done:true});
    report.capturedA = await call("result", [pendingA]);
    expect(report.capturedA).toEqual({ done: true, value: { root: workspaceA, args: ["captured A"] } });
    expect(await call("nativeEditor")).toBeUndefined();
    expect(await call("hasCommand", ["workbench.action.closeActiveEditor"])).toBe(true);
    report.nativeCloseResult = await call("execute", ["workbench.action.closeActiveEditor"]);
    expect(report.nativeCloseResult).toBe(true);
    expect(await call("nativeEditor")).toBeUndefined();
    expect(await browserErrors()).toEqual([]);
    report.result = "passed";
  } finally {
    writeFileSync(join(workspaceA, "release-activation"), "");
    await call("reset");
    writeFileSync(join(root, "observed.json"), JSON.stringify({ ...report, browserErrors: await browserErrors() }, null, 2));
      rmSync(root, { recursive: true, force: true });
}
});

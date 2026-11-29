import { expect, test } from "@playwright/test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createExtensionHostFixture } from "../helpers/extension-host.ts";

const source = String.raw`
const vscode = require("vscode");
exports.activate = ({ subscriptions }) => {
  let savedDocument;
  let mode = "normal";
  let waiting = false;
  let release;
  const events = [];
  subscriptions.push(vscode.workspace.onWillSaveTextDocument(event => {
    if (mode === "normal") {
      events.push({ reason: event.reason, same: event.document === savedDocument });
      event.waitUntil(Promise.resolve([vscode.TextEdit.insert(new vscode.Position(0, 0), "first ")]));
    } else if (mode === "timeout") {
      event.waitUntil(new Promise(() => {}));
    } else {
      event.waitUntil(new Promise(resolve => {
        waiting = true;
        release = () => resolve([vscode.TextEdit.insert(new vscode.Position(0, 0), "stale ")]);
      }));
    }
  }));
  subscriptions.push(vscode.workspace.onWillSaveTextDocument(event => {
    if (mode === "normal") event.waitUntil(Promise.reject(new Error("Rejected save edits")));
  }));
  subscriptions.push(vscode.workspace.onWillSaveTextDocument(event => {
    if (mode !== "normal") return;
    events.push(event.document.getText());
    event.waitUntil(Promise.resolve([
      vscode.TextEdit.insert(new vscode.Position(0, 6), "second "),
      vscode.TextEdit.setEndOfLine(vscode.EndOfLine.CRLF),
    ]).then(edits => {
      try {
        event.waitUntil(Promise.resolve());
      } catch {
        events.push("closed waitUntil");
      }
      return edits;
    }));
  }));
  subscriptions.push(
    vscode.commands.registerCommand("textSave.save", async (file, nextMode) => {
      mode = nextMode;
      waiting = false;
      savedDocument = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
      return savedDocument.save();
    }),
    vscode.commands.registerCommand("textSave.state", () => ({ waiting, events })),
    vscode.commands.registerCommand("textSave.release", () => release()),
  );
};
`;

test("runs extension listeners before saving and drops stale or timed-out edits", async ({ page }) => {
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "vscode-text-save-"));
  const extension = join(root, "extensions", "save");
  mkdirSync(extension, { recursive: true });
  writeFileSync(
    join(extension, "package.json"),
    JSON.stringify({
      publisher: "regression",
      name: "text-save",
      version: "1.0.0",
      main: "extension.cjs",
      activationEvents: ["onCommand:textSave.save"],
    }),
  );
  writeFileSync(join(extension, "extension.cjs"), source);
  const file = join(root, "sample.txt");
  writeFileSync(file, "body\nnext\n");

  const fixture = await createExtensionHostFixture();
  const host = fixture.service;
  const session = "text-save-participants";
  const pending = new Map<number, AbortController>();
  await page.exposeFunction("saveFixtureRead", () => readFileSync(file, "utf8"));
  await page.exposeFunction("saveFixtureWrite", (text: string) => writeFileSync(file, text));
  await page.exposeFunction(
    "saveFixtureExecute",
    async (id: number, command: string, args: unknown[]) => {
      const controller = new AbortController();
      pending.set(id, controller);
      try {
        return await host.executeCommandWithSignal(session, command, args, controller.signal);
      } finally {
        pending.delete(id);
      }
    },
  );
  await page.exposeFunction("saveFixtureCancel", (id: number) => pending.get(id)?.abort());

  const off = host.onMainThreadCall(async (_session, method, _args, id) => {
    try {
      const result =
        method === "workspace.openTextDocument"
          ? await page.evaluate(async () => (await import("/tests/vscode-text-save.fixture.ts")).open())
          : method === "workspace.saveTextDocument"
            ? await page.evaluate(async () => (await import("/tests/vscode-text-save.fixture.ts")).save())
            : undefined;
      host.resolveMainCall(id, result);
    } catch (error) {
      host.resolveMainCall(id, undefined, String(error));
    }
  });
  const save = (mode: string) => host.executeCommand(session, "textSave.save", file, mode);
  const state = () => host.executeCommand(session, "textSave.state");
  const update = (text: string) =>
    page.evaluate(
      async (content) => (await import("/tests/vscode-text-save.fixture.ts")).update(content),
      text,
    );

  try {
    await host.scanExtensions(join(root, "extensions"));
    await host.startSession(session, [root], { storageRoot: join(root, "storage") });
    await page.goto("/tests/vscode-empty.fixture.html");
    await page.evaluate(async (root) => {
      (await import("/tests/vscode-text-save.fixture.ts")).start(root);
    }, root);
    expect(await save("normal")).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("first second body\r\nnext\r\n");
    expect(await state()).toMatchObject({
      events: [{ reason: 1, same: true }, "first body\nnext\n", "closed waitUntil"],
    });

    const waiting = save("concurrent");
    await expect.poll(state).toMatchObject({ waiting: true });
    await update("typed while saving");
    await host.executeCommand(session, "textSave.release");
    expect(await waiting).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("typed while saving");

    await update("save despite timeout");
    expect(await save("timeout")).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("save despite timeout");
  } finally {
    off();
    for (const controller of pending.values()) controller.abort();
    await fixture.dispose(session);
    rmSync(root, { recursive: true, force: true });
  }
});

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, test } from "./fixtures.ts";

test("routes application URI callbacks to one extension and activates it on demand", async ({
  page,
}) => {
  const artifacts = resolve("temp/artifacts");
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "vscode-extension-uris-"));
  const workspace = join(root, "workspace");
  const extensions = join(root, "extensions");
  await mkdir(workspace);

  async function install(name: string, activationEvents: string[], source: string) {
    const folder = join(extensions, name);
    await mkdir(folder, { recursive: true });
    await writeFile(
      join(folder, "package.json"),
      JSON.stringify({
        publisher: "audit",
        name,
        version: "1.0.0",
        main: "index.cjs",
        activationEvents,
      }),
    );
    await writeFile(join(folder, "index.cjs"), source);
  }

  await install("observer", [
    "onStartupFinished",
    "onCommand:uris.open",
    "onCommand:uris.observe",
  ], `
const vscode = require("vscode");
exports.activate = ({ subscriptions }) => {
  const received = [];
  subscriptions.push(
    vscode.window.registerUriHandler({ handleUri(uri) { received.push(uri.path); } }),
    vscode.commands.registerCommand("uris.open", uri => vscode.env.openExternal(vscode.Uri.parse(uri))),
    vscode.commands.registerCommand("uris.observe", () => ({
      received,
      receiverActive: vscode.extensions.getExtension("audit.receiver")?.isActive ?? false,
      scheme: vscode.env.uriScheme,
    })),
  );
};
`);
  await install("receiver", ["onUri"], `
const vscode = require("vscode");
exports.activate = ({ subscriptions }) => {
  const received = [];
  const handler = { handleUri(uri) {
    received.push({
      typed: uri instanceof vscode.Uri,
      scheme: uri.scheme,
      authority: uri.authority,
      path: uri.path,
      query: uri.query,
      fragment: uri.fragment,
    });
  } };
  const registration = vscode.window.registerUriHandler(handler);
  let duplicateRejected = false;
  try {
    vscode.window.registerUriHandler(handler);
  } catch (error) {
    duplicateRejected = error.message.includes("already registered");
  }
  subscriptions.push(
    registration,
    vscode.commands.registerCommand("uris.received", () => ({ received, duplicateRejected })),
    vscode.commands.registerCommand("uris.dispose", () => registration.dispose()),
  );
};
`);

  try {
    await page.goto("/");
    await expect(page.getByText("Search commands", { exact: true })).toBeVisible();
    await page.evaluate(async ({ workspace, extensions }) => {
      const fixture = await import("/tests/vscode-virtual-workbench.fixture.ts");
      await fixture.scanAndOpen(workspace, extensions, true);
    }, { workspace, extensions });
    const activeHost = () =>
      page.evaluate(async (workspace) =>
        (await import("/tests/vscode-virtual-workbench.fixture.ts")).activeHost(workspace),
      workspace);
    await expect.poll(activeHost).toBeTruthy();
    const sessionId = (await activeHost())!;
    const execute = (command: string, args: unknown[] = []) =>
      page.evaluate(async ({ sessionId, command, args }) =>
        (await import("/tests/vscode-virtual-workbench.fixture.ts")).execute(sessionId, command, args),
      { sessionId, command, args });

    expect(await execute("uris.observe")).toEqual({
      received: [],
      receiverActive: false,
      scheme: "harness",
    });
    expect(await execute("uris.open", ["harness://audit.missing/callback"])).toBe(false);
    expect(await execute("__uri.dispatch", [{
      scheme: "https",
      authority: "audit.receiver",
      path: "/callback",
    }])).toBe(false);
    expect(await execute("uris.observe")).toMatchObject({ receiverActive: false, received: [] });

    const callback = "harness://AUDIT.RECEIVER/callback%20path?value=one#selection";
    expect(await execute("uris.open", [callback])).toBe(true);
    const received = [{
      typed: true,
      scheme: "harness",
      authority: "AUDIT.RECEIVER",
      path: "/callback path",
      query: "value=one",
      fragment: "selection",
    }];
    expect(await execute("uris.received")).toEqual({ received, duplicateRejected: true });
    expect(await execute("uris.observe")).toMatchObject({ receiverActive: true, received: [] });

    await execute("uris.dispose");
    expect(await execute("uris.open", [callback])).toBe(false);
    expect(await execute("uris.received")).toEqual({ received, duplicateRejected: true });
    expect(await execute("uris.open", ["harness://audit.observer/ping"])).toBe(true);
    expect(await execute("uris.observe")).toMatchObject({ received: ["/ping"] });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

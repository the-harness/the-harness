import { createExtensionHostFixture } from "../helpers/extension-host.ts";
import { mkdir, writeFile, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "./component-fixtures.ts";

test("Explorer completed operations reach only their captured workspace host", async ({ page }, info) => {
  test.setTimeout(180_000);
  const root = info.outputPath("workspace # % ? ü");
  const extensions = info.outputPath("extensions");
  const extension = join(extensions, "file-events");
  await mkdir(root, { recursive: true });
  await mkdir(extension, { recursive: true });
  await writeFile(join(root, "keep.txt"), "keep");
  await writeFile(join(extension, "package.json"), JSON.stringify({
    name: "file-events", publisher: "test", version: "1.0.0", main: "extension.cjs",
    activationEvents: ["onCommand:fileEvents.read"],
  }));
  await writeFile(join(extension, "extension.cjs"), `
const vscode = require("vscode");
exports.activate = ({subscriptions}) => {
  const events = [];
  const uri = value => ({ uri: value.toString(), path: value.fsPath, query: value.query, fragment: value.fragment });
  subscriptions.push(
    vscode.workspace.onDidCreateFiles(event => events.push({type: "create", files: event.files.map(uri)})),
    vscode.workspace.onDidDeleteFiles(event => events.push({type: "delete", files: event.files.map(uri)})),
    vscode.workspace.onDidRenameFiles(event => events.push({type: "rename", files: event.files.map(file => ({oldUri: uri(file.oldUri), newUri: uri(file.newUri)}))})),
    vscode.commands.registerCommand("fileEvents.read", () => events)
  );
};`);
  const backend = await createExtensionHostFixture();
  const [{ WorkspaceBrowseService }, { NodeFsService }, { serializeValue }] = await Promise.all([
    backend.modules.load<typeof import("../../packages/workspace-fs/src/index.ts")>("/packages/workspace-fs/src/index.ts"),
    backend.modules.load<typeof import("../../packages/fs-node/src/index.ts")>("/packages/fs-node/src/index.ts"),
    backend.modules.load<typeof import("../../packages/variants/src/index.ts")>("/packages/variants/src/index.ts"),
  ]);
  const { OsFsPath } = await backend.modules.load<typeof import("../../packages/fs/src/index.ts")>("/packages/fs/src/index.ts");
  backend.scope.provide(WorkspaceBrowseService);
  backend.scope.provide(NodeFsService);
  await backend.scope.ready();
  const browse = backend.scope.get(WorkspaceBrowseService);
  const nodeFs = backend.scope.get(NodeFsService);
  const harnessId = "local" as import("../../packages/harness-identity/src/types.ts").HarnessId;
  const toOsPath = (p: string) => OsFsPath.create({ harnessId, path: p });
  const host = backend.service;
  const stopMain = host.onMainThreadCall((_session, _method, _args, id) => host.resolveMainCall(id, undefined));
  await host.scanExtensions(extensions);
  for (const id of ["first", "second"]) {
    await host.startSession(id, [root], { storageRoot: info.outputPath("storage") });
    await host.activateByEvent(id, "onCommand:fileEvents.read");
  }
  const fixture = "/tests/explorer-file-events.fixture.ts";
  const execute = (id: string) => host.executeCommand(id, "fileEvents.read");
  await page.route("**/explorer-file-events/rpc", async route => {
    const {path, input} = route.request().postDataJSON();
    let value;
    try {
      if (path === "rpc:workspaceBrowse.readDir") {
        const res = await browse.readDir(input.root.path, input.dir.path, input.showIgnored);
        value = serializeValue({
          ok: true,
          value: {
            entries: res.entries.map((entry) => ({ ...entry, path: toOsPath(entry.path) })),
            truncated: res.truncated,
          },
        });
      } else if (path === "rpc:workspaceBrowse.setSessionRoots") {
        value = undefined;
      } else if (path === "rpc:fs.stat") {
        value = await nodeFs.stat(input.path);
      } else if (path === "rpc:fs.read") {
        const res = await nodeFs.read(input.path);
        value = { ...res, bytes: [...res.bytes] };
      } else if (path === "rpc:fs.write") {
        value = await nodeFs.write(input.path, new Uint8Array(input.bytes ?? []), {
          create: input.create,
          overwrite: input.overwrite,
        });
      } else if (path === "rpc:fs.mkdir") {
        await nodeFs.mkdir(input.path);
        value = null;
      } else if (path === "rpc:fs.rename") {
        value = await nodeFs.rename(input.from, input.to);
      } else if (path === "rpc:fs.delete") {
        value = await nodeFs.delete(input.path, { recursive: input.recursive });
      } else throw new Error(`Unexpected request: ${path}`);
      await route.fulfill({json: {value}});
    } catch (error) {
      await route.fulfill({json: {error: String(error)}});
    }
  });
  await page.route("**/explorer-file-events/event", async route => {
    const {host: index, command, payload} = route.request().postDataJSON();
    await host.executeCommand(index === 0 ? "first" : "second", command, payload);
    await route.fulfill({json: {}});
  });
  try {
    await page.goto("/tests/explorer-file-events.fixture.html");
    const {first, second} = await page.evaluate(async ({f, root}) => (await import(f)).mountExplorer(root), {f: fixture, root});
    const firstHost = "first";
    const secondHost = "second";
    const select = async (id: string) => {
      await page.evaluate(async ({f, id}) => (await import(f)).selectOwner(id), {f: fixture, id});
    };
    const tree = page.getByRole("tree", { name: "Explorer", exact: true });
    const row = (name: string) => tree.getByRole("treeitem", {name, exact: true});
    const events: unknown[] = [];
    const uri = (path: string) => ({uri: pathToFileURL(path).href, path, query: "", fragment: ""});
    async function hold(method: string) {
      await page.evaluate(async ({f, root, method}) => (await import(f)).holdNext(root, method), {f: fixture, root, method});
    }
    async function finish(event?: unknown) {
      await page.evaluate(async ({f, second}) => (await import(f)).switchWhilePending(second), {f: fixture, second});
      await page.evaluate(async (f) => (await import(f)).finish(), fixture);
      if (event) events.push(event);
      await expect.poll(() => execute(firstHost)).toEqual(events);
      expect(await execute(secondHost)).toEqual([]);
      await select(first);
    }
    async function rename(name: string, next: string) {
      await row(name).click({button: "right"});
      await page.getByRole("menuitem", {name: "Rename", exact: true}).click();
      const input = page.getByRole("textbox", {name: "Rename to", exact: true});
      await input.fill(next);
      await input.press("Enter");
    }
    async function remove(name: string) {
      await row(name).click({button: "right"});
      await page.getByRole("menuitem", {name: "Delete…", exact: true}).click();
      await page.getByRole("alertdialog").getByRole("button", {name: "Delete", exact: true}).click();

    }
    const filename = "created # % ? ü.txt";
    await hold("createFile");
    await page.getByRole("button", {name: "New File", exact: true}).click();
    await page.getByRole("textbox", {name: "New file name", exact: true}).fill(filename);
    await page.getByRole("textbox", {name: "New file name", exact: true}).press("Enter");
    await finish({type: "create", files: [uri(join(root, filename))]});
    expect(await readFile(join(root, filename), "utf8")).toBe("");
    await expect(row(filename)).toBeVisible();
    await hold("renamePath");
    await rename(filename, "renamed # % ? ü.txt");
    await finish({type: "rename", files: [{oldUri: uri(join(root, filename)), newUri: uri(join(root, "renamed # % ? ü.txt"))}]});
    await hold("deletePath");
    await remove("renamed # % ? ü.txt");
    await finish({type: "delete", files: [uri(join(root, "renamed # % ? ü.txt"))]});
    await hold("createDir");
    await page.getByRole("button", {name: "New Folder", exact: true}).click();
    await page.getByRole("textbox", {name: "New folder name", exact: true}).fill("folder # ?");
    await page.getByRole("textbox", {name: "New folder name", exact: true}).press("Enter");
    await finish({type: "create", files: [uri(join(root, "folder # ?"))]});
    await writeFile(join(root, "folder # ?", "child.txt"), "child");
    await hold("renamePath");
    await rename("folder # ?", "renamed folder");
    await finish({type: "rename", files: [{oldUri: uri(join(root, "folder # ?")), newUri: uri(join(root, "renamed folder"))}]});
    await hold("deletePath");
    await remove("renamed folder");
    await finish({type: "delete", files: [uri(join(root, "renamed folder"))]});
    // External disk changes and unchanged inline names are not Explorer operations.
    await rename("keep.txt", "keep.txt");
    await writeFile(join(root, "external.txt"), "external");
    await page.getByRole("button", {name: "Refresh Explorer", exact: true}).click();
    await expect(row("external.txt")).toBeVisible();
    expect(await execute(firstHost)).toEqual(events);
    // Delete returns success when another actor already removed the item.
    await hold("deletePath");
    await remove("external.txt");
    await rm(join(root, "external.txt"));
    await finish();
    // Atomic exclusive file creation fails without notifying either host if file already exists.
    await hold("createFile");
    await page.getByRole("button", {name: "New File", exact: true}).click();
    await page.getByRole("textbox", {name: "New file name", exact: true}).fill("raced-file.txt");
    await page.getByRole("textbox", {name: "New file name", exact: true}).press("Enter");
    await writeFile(join(root, "raced-file.txt"), "external");
    await finish();
    // Recursive mkdir is idempotent (void) and still targets only the captured owner host.
    await hold("createDir");
    await page.getByRole("button", {name: "New Folder", exact: true}).click();
    await page.getByRole("textbox", {name: "New folder name", exact: true}).fill("existing folder");
    await page.getByRole("textbox", {name: "New folder name", exact: true}).press("Enter");
    await mkdir(join(root, "existing folder"));
    await finish({type: "create", files: [uri(join(root, "existing folder"))]});
    // A failed filesystem rename must not notify either extension host.
    await hold("renamePath");
    await rename("keep.txt", "missing.txt");
    await rm(join(root, "keep.txt"));
    await finish();
  } finally {
    stopMain();
    await backend.dispose("first", "second");
  }
});

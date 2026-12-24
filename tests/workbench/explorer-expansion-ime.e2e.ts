import { mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { parseJsonFrame, stringifyJsonFrame } from "../helpers/transport-frames.ts";
import { expect, test, type Page } from "./fixtures.ts";

const evidence = process.env.HARNESS_UX_EVIDENCE;
test.setTimeout(60_000);
async function shot(page: Page, name: string) {
  if (evidence) await page.screenshot({ path: `${evidence}/${name}.png` });
}

const HARNESS_ID = "local";

function serializedOsPath(path: string) {
  return { $variants: ["core:fs:path", "core:fs:os"], harnessId: HARNESS_ID, path };
}

async function workspaceFileServer(page: Page, root: string) {
  await page.routeWebSocket((url) => url.pathname === "/api/transport/ws", (socket) => {
    socket.onMessage(async (raw) => {
      const frame = parseJsonFrame(raw);
      if (frame.type === "hello") {
        socket.send(
          JSON.stringify({
            type: "ready",
            id: frame.id,
            surfaceId: frame.surfaceId,
            authority: {
              $variants: ["core:access:authority"],
              principal: { $variants: ["core:access:principal", "core:access:principal:owner"] },
              grants: [
                {
                  $variants: ["core:access:grant"],
                  path: [],
                  capabilities: [{ $variants: ["core:access:capability", "core:access:capability:all"] }],
                },
              ],
            },
          }),
        );
        return;
      }
      if (frame.type === "ping") {
        socket.send(JSON.stringify({ type: "pong", id: frame.id }));
        return;
      }
      if (frame.type !== "request") return;
      try {
        const input = frame.body;
        let result: unknown;
        switch (frame.route) {
          case "rpc:harnessIdentity.get":
            result = { harnessId: HARNESS_ID };
            break;
          case "rpc:workspaceBrowse.readDir": {
            const rootPath: string = input.root?.path ?? root;
            const dirPath: string = input.dir?.path ?? rootPath;
            const dirents = await readdir(dirPath, { withFileTypes: true });
            const entries = await Promise.all(
              dirents.map(async (dirent) => {
                const full = join(dirPath, dirent.name);
                const info = await stat(full);
                return {
                  name: dirent.name,
                  path: serializedOsPath(full),
                  relativePath: relative(rootPath, full).replaceAll("\\", "/"),
                  type: dirent.isDirectory() ? "directory" : "file",
                  size: info.size,
                  mtimeMs: info.mtimeMs,
                };
              }),
            );
            result = { ok: true, value: { entries, truncated: false } };
            break;
          }
          case "rpc:workspaceBrowse.setSessionRoots":
            result = undefined;
            break;
          case "rpc:fs.capabilities":
            result = {
              ok: true,
              value: {
                read: true,
                write: true,
                watch: false,
                listDir: true,
              },
            };
            break;
          case "rpc:fs.stat": {
            const info = await stat(input.path.path);
            result = {
              ok: true,
              value: {
                type: info.isDirectory() ? "directory" : "file",
                size: info.size,
                mtimeMs: info.mtimeMs,
              },
            };
            break;
          }
          case "rpc:fs.read": {
            const bytes = await readFile(input.path.path);
            const info = await stat(input.path.path);
            result = {
              ok: true,
              value: { bytes, size: info.size, mtimeMs: info.mtimeMs, tooLarge: false },
            };
            break;
          }
          case "rpc:fs.rename": {
            await rename(input.from.path, input.to.path);
            result = { ok: true, value: { path: serializedOsPath(input.to.path) } };
            break;
          }
          default:
            throw new Error(`Unexpected workspace request: ${frame.route}`);
        }
        socket.send(stringifyJsonFrame({ type: "response", id: frame.id, ok: true, result }));
      } catch (error) {
        socket.send(JSON.stringify({ type: "response", id: frame.id, ok: false, error: String(error) }));
      }
    });
  });
}

test("Explorer preserves nested expansion when a parent folder is reopened", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("project");
  await mkdir(join(root, "parent", "nested"), { recursive: true });
  await writeFile(join(root, "parent", "nested", "result.txt"), "result");
  await workspaceFileServer(page, root);
  await page.goto("/tests/explorer-expanded-refresh.fixture.html");
  await page.evaluate(async (root) => (await import("/tests/explorer-expanded-refresh.fixture.ts")).mountExplorer(root), root);
  const tree = page.getByRole("tree", { name: "Explorer", exact: true });
  const parent = tree.getByRole("treeitem", { name: "parent", exact: true });
  const nested = tree.getByRole("treeitem", { name: "nested", exact: true });
  await parent.click();
  await nested.click();
  await expect(tree.getByRole("treeitem", { name: "result.txt", exact: true })).toBeVisible();
  await parent.locator(".vc-tree-twistie").click();
  await parent.locator(".vc-tree-twistie").click();
  await shot(page, "explorer-nested-expansion");
  await expect(nested).toHaveAttribute("aria-expanded", "true");
  await expect(tree.getByRole("treeitem", { name: "result.txt", exact: true })).toBeVisible();
});

test("Explorer name editing preserves legacy IME Enter and Escape events", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("project");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "before.txt"), "original");
  await workspaceFileServer(page, root);
  await page.goto("/tests/explorer-expanded-refresh.fixture.html");
  await page.evaluate(async (root) => (await import("/tests/explorer-expanded-refresh.fixture.ts")).mountExplorer(root), root);
  const tree = page.getByRole("tree", { name: "Explorer", exact: true });
  await tree.getByRole("treeitem", { name: "before.txt", exact: true }).click();
  await tree.press("F2");
  const input = tree.getByRole("textbox", { name: "Rename to", exact: true });
  await input.fill("after.txt");
  await input.dispatchEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true });
  await shot(page, "explorer-rename-ime");
  await expect(input).toBeFocused();
  expect(await readFile(join(root, "before.txt"), "utf8")).toBe("original");
  await input.dispatchEvent("keydown", { key: "Escape", keyCode: 229, bubbles: true });
  await expect(input).toBeFocused();
  await input.press("Enter");
  await expect(tree.getByRole("treeitem", { name: "after.txt", exact: true })).toBeVisible();
});

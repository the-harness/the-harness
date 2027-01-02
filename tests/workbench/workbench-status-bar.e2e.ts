import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseJsonFrame, stringifyJsonFrame } from "../helpers/transport-frames.ts";
import { expect, test, type Page, type WebSocketRoute } from "./fixtures.ts";

const transportPath = "**/api/transport/ws";
const workspacePath = "stream:state-sync:workspaces.items";
const sessionsPath = "stream:state-sync:sessions.items";
const digestsPath = "stream:state-sync:session-digest.digests";
const statusesPath = "stream:state-sync:session-status.active";

async function stageConversationActivity(page: Page, roots: [string, string]) {
  const [frontendRoot, releaseRoot] = roots;
  await Promise.all(roots.map((root) => mkdir(root, { recursive: true })));
  const workspaces = [
    {
      id: "status-frontend",
      name: "Frontend",
      executors: [{ folders: [{ $variants: ["core:fs:path", "core:fs:os"], harnessId: "local", path: frontendRoot }] }],
    },
    {
      id: "status-release",
      name: "Release",
      executors: [{ folders: [{ $variants: ["core:fs:path", "core:fs:os"], harnessId: "local", path: releaseRoot }] }],
    },
  ];
  const sessions = [
    { id: "status-build" },
    { id: "status-review" },
    { id: "status-tests" },
  ];
  const digests = {
    "status-build": {
      "core:session-title:title": "Build docs",
      "core:session:workspaceId": "status-frontend",
      "core:session:createdAt": 3,
      "core:session:updatedAt": 3,
    },
    "status-review": {
      "core:session-title:title": "Review release",
      "core:session:workspaceId": "status-release",
      "core:session:createdAt": 2,
      "core:session:updatedAt": 2,
    },
    "status-tests": {
      "core:session-title:title": "Run tests",
      "core:session:workspaceId": "status-release",
      "core:session:createdAt": 1,
      "core:session:updatedAt": 1,
    },
  };
  const snapshots = new Map<string, object>([
    [workspacePath, { rev: 0, items: workspaces }],
    [sessionsPath, { rev: 0, items: sessions }],
    [digestsPath, { entries: digests }],
    [statusesPath, { entries: {
      "status-build": { $variants: ["core:session-status:running"], step: "Building" },
      "status-review": { $variants: ["core:session-status:waiting-for-user"], reason: "Approve changes" },
      "status-tests": { $variants: ["core:session-status:running"], step: "Checking" },
    } }],
  ]);

  const activityStream = Promise.withResolvers<{ client: WebSocketRoute; id: string }>();
  await page.routeWebSocket(transportPath, (client) => {
    const server = client.connectToServer();
    const snapshotStreams = new Set<string>();
    client.onMessage((message) => {
      const { type, route, id } = parseJsonFrame(message);
      const snapshot = type === "stream:open" && snapshots.get(route);
      if (snapshot) {
        snapshotStreams.add(id);
        client.send(stringifyJsonFrame({ type: "stream:data", id, data: { type: "snapshot", snapshot } }));
        if (route === statusesPath) activityStream.resolve({ client, id });
      } else if (type !== "stream:close" || !snapshotStreams.delete(id)) {
        server.send(message);
      }
    });
  });

  return async (patch: { set?: Record<string, object>; delete?: string[] }) => {
    const { client, id } = await activityStream.promise;
    client.send(
      stringifyJsonFrame({
        type: "stream:data",
        id,
        data: { type: "frame", frame: { type: "patch", ...patch } },
      }),
    );
  };
}

test("workbench status opens the correct conversation across workspaces", async ({ page }, info) => {
  await stageConversationActivity(page, [info.outputPath("frontend"), info.outputPath("release")]);
  await page.goto("/");

  const status = page.locator('footer.statusbar[aria-label="Status Bar"]');
  const activity = status.getByRole("button", { name: "Conversation activity", exact: true });
  await expect(activity).toContainText("1 needs input");
  await expect(activity).toContainText("2 running");

  await activity.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu", { name: "Conversation activity", exact: true });
  const items = menu.getByRole("menuitem");
  await expect(items).toHaveText([/Review release/, /Build docs/, /Run tests/]);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(activity).toBeFocused();

  const chat = page.getByRole("region", { name: "Conversation", exact: true });
  await activity.click();
  await menu.getByRole("menuitem", { name: /Build docs/ }).click();
  await expect(chat.getByRole("heading", { name: "Build docs", exact: true })).toBeVisible();

  await page.setViewportSize({ width: 430, height: 750 });
  await expect(activity).toBeInViewport();
  await activity.click();
  await expect(menu).toBeInViewport();
  await menu.getByRole("menuitem", { name: /Review release/ }).click();
  await expect(chat.getByRole("heading", { name: "Review release", exact: true })).toBeVisible();
});

test("conversation activity keeps keyboard navigation through status updates", async ({ page }, info) => {
  const updateActivity = await stageConversationActivity(page, [
    info.outputPath("frontend"),
    info.outputPath("release"),
  ]);
  await page.goto("/");

  const activity = page.getByRole("button", { name: "Conversation activity", exact: true });
  const menu = page.getByRole("menu", { name: "Conversation activity", exact: true });
  const build = menu.getByRole("menuitem", { name: /^Build docs/ });
  const review = menu.getByRole("menuitem", { name: /^Review release/ });
  await activity.focus();
  await page.keyboard.press("Enter");
  await expect(review).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(build).toBeFocused();

  await updateActivity({
    set: { "status-build": { $variants: ["core:session-status:waiting-for-user"], reason: "Approve build" } },
  });
  await expect(
    menu.getByRole("group", { name: "Needs input" }).getByRole("menuitem", { name: /^Build docs/ }),
  ).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(review).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(build).toBeFocused();
  await page.keyboard.press("Enter");
  const conversation = page.getByRole("region", { name: "Conversation", exact: true });
  await expect(conversation.getByRole("heading", { name: "Build docs", exact: true })).toBeVisible();

  await activity.focus();
  await page.keyboard.press("Enter");
  await expect(build).toBeFocused();
  await updateActivity({ delete: ["status-build"] });
  await expect(build).toHaveCount(0);
  await expect(review).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: /^Run tests/ })).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(activity).toBeFocused();
  const connection = page.getByRole("button", { name: "Harness connection", exact: true });
  await connection.focus();
  await updateActivity({ delete: ["status-tests"] });
  await expect(activity).not.toContainText("running");
  await expect(connection).toBeFocused();
});

test("workbench status keeps its contributed items and reports a closed connection", async ({
  page,
}) => {
  let socket: WebSocketRoute | undefined;
  let disconnected = false;
  await page.routeWebSocket(transportPath, (client) => {
    if (disconnected) {
      client.close({ code: 1012, reason: "Fixture disconnected" });
      return;
    }
    socket = client;
    client.connectToServer();
  });
  await page.goto("/");

  await page.getByRole("button", { name: "Manage", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  await page.getByRole("combobox", { name: "Color theme", exact: true }).click();
  await page.getByRole("option", { name: "Light 2026", exact: true }).click();
  await page.getByRole("button", { name: "Close Settings", exact: true }).click();

  const footer = page.locator('footer.statusbar[aria-label="Status Bar"]');
  const connection = footer.getByRole("button", { name: "Harness connection", exact: true });
  const details = page.getByRole("dialog", { name: "Harness connection", exact: true });
  await expect(connection).toHaveText("Local");
  await expect(connection).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await connection.hover();
  await expect(details).toBeHidden();
  await connection.click();
  await expect(details.getByText("Connected", { exact: true })).toBeVisible();
  await expect(details).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(details.getByText("Local", { exact: true })).toBeVisible();
  await expect(details.getByText("Host", { exact: true })).toBeVisible();
  await expect(details.getByText("Endpoint", { exact: true })).toBeVisible();
  await expect(details.locator("code")).toHaveText(/^wss?:\/\/.+\/api\/transport\/ws$/);
  const box = (await details.boundingBox())!;
  expect(box.y).toBeLessThan(100);
  expect(box.x + box.width / 2).toBeCloseTo(page.viewportSize()!.width / 2, 0);
  await expect(details).toBeFocused();
  await expect(details.getByRole("button")).toHaveCount(1, { timeout: 15_000 });
  await expect(details.getByRole("button", { name: "Close connection details" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(details).toHaveCount(0);
  await expect(connection).toBeFocused();

  await connection.press("Enter");
  await expect(details).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(connection).toBeFocused();

  const packageModule = (path: string) =>
    `/@fs${fileURLToPath(new URL(`../../packages/${path}`, import.meta.url))}`;
  await page.evaluate(async ({ app, statusBar }) => {
    const [{ appScope }, { UiStatusBarService }] = await Promise.all([import(app), import(statusBar)]);
    const scope = appScope();
    const item = scope.run(() => scope.get(UiStatusBarService).useItem({ alignment: "right" }));
    item.text = "Contributed status";
    item.visible = true;
  }, { app: "/tests/app-scope.ts", statusBar: packageModule("ui-status-bar/src/index.ts") });
  await expect(footer.getByText("Contributed status", { exact: true })).toBeVisible();

  disconnected = true;
  socket?.close({ code: 1012, reason: "Fixture disconnected" });
  await expect(connection).toContainText(/^Reconnecting/);
  await expect(connection).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await connection.press("Enter");
  await expect(details.getByText("Reconnecting…", { exact: true })).toBeVisible();
  await expect(details.getByText("Fixture disconnected", { exact: true })).toBeVisible();
  await expect(footer.getByText("Contributed status", { exact: true })).toBeVisible();
  const reconnectNow = details.getByRole("button", { name: "Reconnect now" });
  await expect(reconnectNow).toBeEnabled();
  await expect(reconnectNow).toBeFocused();
  disconnected = false;
  await reconnectNow.press("Enter");
  await expect(details.getByText("Connected", { exact: true })).toBeVisible();
  await expect(details).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(details).toBeHidden();
  await expect(connection).toBeFocused();

  disconnected = true;
  socket?.close({ code: 4401, reason: "Unauthorized" });
  await expect(connection).toHaveText("Disconnected");
  await expect(connection).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await connection.press("Enter");
  await expect(details.getByText("Disconnected", { exact: true })).toBeVisible();
  await expect(details.getByText("Unauthorized", { exact: true })).toBeVisible();
  const retry = details.getByRole("button", { name: "Retry connection" });
  await expect(retry).toBeEnabled();
  await expect(retry).toBeFocused();
  disconnected = false;
  await retry.press("Enter");
  await expect(details.getByText("Connected", { exact: true })).toBeVisible();
  await expect(details).toBeFocused();
});

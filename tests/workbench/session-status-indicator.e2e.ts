import { mkdir } from "node:fs/promises";
import { parseJsonFrame, stringifyJsonFrame } from "../helpers/transport-frames.ts";
import { expect, test, waitForWorkbench } from "./fixtures.ts";

const transportPath = "**/api/transport/ws";
const workspacePath = "stream:state-sync:workspaces.items";
const sessionsPath = "stream:state-sync:sessions.items";
const digestsPath = "stream:state-sync:session-digest.digests";
const statusesPath = "stream:state-sync:session-status.active";

test("session status renders as a colored trailing dot without replacing the icon or losing color when selected", async ({
  page,
}, testInfo) => {
  const root = testInfo.outputPath("status-workspace");
  await mkdir(root, { recursive: true });

  const workspaces = [{
    id: "ws-status",
    name: "Status WS",
    executors: [{ folders: [{ $variants: ["core:fs:path", "core:fs:os"], harnessId: "local", path: root }] }],
  }];
  const sessions = [
    { id: "s-running" },
    { id: "s-waiting" },
    { id: "s-completed" },
    { id: "s-failed" },
    { id: "s-idle" },
  ];
  const digests = {
    "s-running": {
      "core:session-title:title": "Running session",
      "core:session:workspaceId": "ws-status",
      "core:session:createdAt": 5,
      "core:session:updatedAt": 5,
    },
    "s-waiting": {
      "core:session-title:title": "Waiting session",
      "core:session:workspaceId": "ws-status",
      "core:session:createdAt": 4,
      "core:session:updatedAt": 4,
    },
    "s-completed": {
      "core:session-title:title": "Completed session",
      "core:session:workspaceId": "ws-status",
      "core:session:createdAt": 3,
      "core:session:updatedAt": 3,
    },
    "s-failed": {
      "core:session-title:title": "Failed session",
      "core:session:workspaceId": "ws-status",
      "core:session:createdAt": 2,
      "core:session:updatedAt": 2,
    },
    "s-idle": {
      "core:session-title:title": "Idle session",
      "core:session:workspaceId": "ws-status",
      "core:session:createdAt": 1,
      "core:session:updatedAt": 1,
    },
  };
  const snapshots = new Map<string, object>([
    [workspacePath, { rev: 0, items: workspaces }],
    [sessionsPath, { rev: 0, items: sessions }],
    [digestsPath, { entries: digests }],
    [
      statusesPath,
      {
        entries: {
          "s-running": { $variants: ["core:session-status:running"], step: "Working" },
          "s-waiting": { $variants: ["core:session-status:waiting-for-user"], reason: "Approve" },
          "s-completed": { $variants: ["core:session-status:completed"] },
          "s-failed": { $variants: ["core:session-status:failed"], message: "Boom" },
        },
      },
    ],
  ]);

  await page.routeWebSocket(transportPath, (client) => {
    const server = client.connectToServer();
    const snapshotStreams = new Set<string>();
    client.onMessage((message) => {
      const { type, route, id } = parseJsonFrame(message);
      const snapshot = type === "stream:open" && snapshots.get(route);
      if (snapshot) {
        snapshotStreams.add(id);
        client.send(stringifyJsonFrame({ type: "stream:data", id, data: { type: "snapshot", snapshot } }));
      } else if (type !== "stream:close" || !snapshotStreams.delete(id)) {
        server.send(message);
      }
    });
  });

  await page.goto("/");
  await waitForWorkbench(page);

  const row = (id: string) => page.locator(`.sessions-panel .vc-tree-row[data-id="${id}"]`);
  for (const id of ["s-running", "s-waiting", "s-completed", "s-failed", "s-idle"]) {
    await expect(row(id)).toBeVisible();
    await expect(row(id).locator(".vc-tree-node-icon")).toHaveClass(/i-codicon-chat-sparkle/);
  }

  await expect(row("s-idle").locator(".session-status-dot")).toHaveCount(0);

  const expectedColors = await page.evaluate(() => {
    const resolve = (token: string) => {
      const probe = document.createElement("span");
      probe.style.backgroundColor = `var(${token})`;
      document.body.append(probe);
      const color = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return color;
    };
    return {
      running: resolve("--accent"),
      waiting: resolve("--modified"),
      completed: resolve("--green"),
      failed: resolve("--red"),
    };
  });

  const idleLabelColor = await row("s-idle")
    .locator(".vc-tree-label")
    .evaluate((el) => getComputedStyle(el).color);

  const cases = [
    { id: "s-running", color: expectedColors.running, pulse: true },
    { id: "s-waiting", color: expectedColors.waiting, pulse: false },
    { id: "s-completed", color: expectedColors.completed, pulse: false },
    { id: "s-failed", color: expectedColors.failed, pulse: false },
  ] as const;

  for (const item of cases) {
    const dot = row(item.id).locator(".vc-tree-trailing .session-status-dot");
    await expect(dot).toBeVisible();
    expect(await dot.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(item.color);
    if (item.pulse) await expect(dot).toHaveClass(/\bpulse\b/);
    else await expect(dot).not.toHaveClass(/\bpulse\b/);
    expect(
      await row(item.id).locator(".vc-tree-label").evaluate((el) => getComputedStyle(el).color),
    ).toBe(idleLabelColor);
  }

  // Selecting a row must preserve the trailing dot's status color.
  for (const item of [cases[0], cases[2]]) {
    await row(item.id).click();
    await expect(row(item.id)).toHaveClass(/\bselected\b/);
    const dot = row(item.id).locator(".vc-tree-trailing .session-status-dot");
    await expect(dot).toBeVisible();
    expect(await dot.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(item.color);
  }
});

test("completed dot on the currently viewed session clears on click, typing, or switching away", async ({
  page,
}, testInfo) => {
  const root = testInfo.outputPath("status-ack-workspace");
  await mkdir(root, { recursive: true });

  const workspaces = [{
    id: "ws-ack",
    name: "Ack WS",
    executors: [{ folders: [{ $variants: ["core:fs:path", "core:fs:os"], harnessId: "local", path: root }] }],
  }];
  const sessions = [{ id: "s-one" }, { id: "s-two" }];
  const digests = {
    "s-one": {
      "core:session-title:title": "Session One",
      "core:session:workspaceId": "ws-ack",
      "core:session:createdAt": 2,
      "core:session:updatedAt": 2,
    },
    "s-two": {
      "core:session-title:title": "Session Two",
      "core:session:workspaceId": "ws-ack",
      "core:session:createdAt": 1,
      "core:session:updatedAt": 1,
    },
  };
  const snapshots = new Map<string, object>([
    [workspacePath, { rev: 0, items: workspaces }],
    [sessionsPath, { rev: 0, items: sessions }],
    [digestsPath, { entries: digests }],
    [statusesPath, { entries: {} }],
  ]);

  const statusStream = Promise.withResolvers<{ client: import("./fixtures.ts").WebSocketRoute; id: string }>();
  const acknowledged: string[] = [];

  await page.routeWebSocket(transportPath, (client) => {
    const server = client.connectToServer();
    const snapshotStreams = new Set<string>();
    client.onMessage((message) => {
      const frame = parseJsonFrame(message);
      const { type, route, id } = frame;
      if (type === "request" && route === "rpc:session-status.acknowledge") {
        const sessionId = (frame.body as { sessionId?: string } | undefined)?.sessionId;
        if (sessionId) {
          acknowledged.push(sessionId);
          void statusStream.promise.then(({ client: streamClient, id: streamId }) => {
            streamClient.send(
              stringifyJsonFrame({
                type: "stream:data",
                id: streamId,
                data: { type: "frame", frame: { type: "patch", delete: [sessionId] } },
              }),
            );
          });
        }
        client.send(stringifyJsonFrame({ type: "response", id, ok: true, result: null }));
        return;
      }
      const snapshot = type === "stream:open" && snapshots.get(route);
      if (snapshot) {
        snapshotStreams.add(id);
        client.send(stringifyJsonFrame({ type: "stream:data", id, data: { type: "snapshot", snapshot } }));
        if (route === statusesPath) statusStream.resolve({ client, id });
      } else if (type !== "stream:close" || !snapshotStreams.delete(id)) {
        server.send(message);
      }
    });
  });

  const markCompleted = async (sessionId: string) => {
    const { client, id } = await statusStream.promise;
    client.send(
      stringifyJsonFrame({
        type: "stream:data",
        id,
        data: {
          type: "frame",
          frame: { type: "patch", set: { [sessionId]: { $variants: ["core:session-status:completed"] } } },
        },
      }),
    );
  };

  await page.goto("/");
  await waitForWorkbench(page);

  const row = (id: string) => page.locator(`.sessions-panel .vc-tree-row[data-id="${id}"]`);
  const dot = (id: string) => row(id).locator(".vc-tree-trailing .session-status-dot");

  // Open Session One and wait for its ChatPanel to mount.
  await row("s-one").click();
  const chatPanel = page.locator(".chat-panel").first();
  await expect(chatPanel).toBeVisible();
  acknowledged.length = 0;

  // 1. Clicking inside the session tab clears its completed dot.
  await markCompleted("s-one");
  await expect(dot("s-one")).toBeVisible();
  await chatPanel.locator(".chat-heading").click();
  await expect(dot("s-one")).toHaveCount(0);
  expect(acknowledged).toContain("s-one");
  acknowledged.length = 0;

  // 2. Typing inside the session tab clears its completed dot.
  await markCompleted("s-one");
  await expect(dot("s-one")).toBeVisible();
  await chatPanel.locator("textarea").first().focus();
  await page.keyboard.press("a");
  await expect(dot("s-one")).toHaveCount(0);
  expect(acknowledged).toContain("s-one");
  acknowledged.length = 0;

  // 3. Switching away to another session clears the previous session's completed dot.
  await markCompleted("s-one");
  await expect(dot("s-one")).toBeVisible();
  await row("s-two").click();
  await expect(dot("s-one")).toHaveCount(0);
  expect(acknowledged).toContain("s-one");
});

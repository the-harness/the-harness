import { mkdirSync } from "node:fs";
import type { Page } from "./fixtures.ts";

export async function screenshot(page: Page, name: string) {
  const dir = process.env.INTEGRATIONS_EVIDENCE;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}.png` });
}

export async function openMcp(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Open command palette", exact: true }).click();
  await page.getByText("MCP: Manage Servers", { exact: true }).click();
  const panel = page.getByRole("region", { name: "MCP servers" });
  await panel.getByRole("button", { name: "Add Server", exact: true }).click();
  return panel;
}

export function rejectWrites(page: Page, suffix: string) {
  const writes: unknown[] = [];
  void page.routeWebSocket((url) => url.pathname === "/api/transport/ws", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((raw) => {
      const frame = JSON.parse(raw.toString());
      if (frame.type === "stream:open" && frame.path === "/stream/state-sync:gateway.catalog") {
        socket.send(JSON.stringify({ type: "stream:data", id: frame.id, data: JSON.stringify({ type: "snapshot", snapshot: { value: { defaultHarnessId: "local-default", items: [{ harnessId: "local-default", name: "Local fixture", kind: "local", status: "connected" }] } } }) }));
      } else if (frame.type === "request" && frame.path.endsWith(suffix)) {
        writes.push(JSON.parse(frame.body));
        socket.send(JSON.stringify({ type: "response", id: frame.id, ok: false, error: "Unexpected invalid submission" }));
      } else server.send(raw);
    });
  });
  return writes;
}

export { expect, test } from "./fixtures.ts";

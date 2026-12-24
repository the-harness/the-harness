import { mkdirSync } from "node:fs";
import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";

test.setTimeout(120_000);

export async function capture(page: Page, name: string) {
  const directory = `temp/artifacts/integrations-audit/${process.env.UX_BEFORE ? "before" : "after"}`;
  mkdirSync(directory, { recursive: true });
  await page.screenshot({ path: `${directory}/${name}.png` });
}

export async function open(page: Page, kind: "mcp" | "acp" = "mcp") {
  await page.goto("/");
  await waitForWorkbench(page);
  await page.getByRole("button", { name: "Open command palette", exact: true }).click();
  await page.getByText(kind === "mcp" ? "MCP: Manage Servers" : "Manage ACP Agents", { exact: true }).click();
  const panel = page.getByRole("region", { name: kind === "mcp" ? "MCP servers" : "ACP agents", exact: true });
  await panel.getByRole("button", { name: kind === "mcp" ? "Add Server" : "Add Agent", exact: true }).click();
  return panel;
}

export async function intercept(page: Page, responses: Record<string, unknown | Error>) {
  const calls: Record<string, unknown[]> = {};
  await page.routeWebSocket((url) => url.pathname === "/api/transport/ws", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((raw) => {
      const frame = JSON.parse(raw.toString());
      const key = Object.keys(responses).find((suffix) => frame.route?.endsWith(suffix));
      if (frame.type === "stream:open" && frame.route === "state-sync:gateway.catalog") {
        socket.send(JSON.stringify({ type: "stream:data", id: frame.id, data: JSON.stringify({ type: "snapshot", snapshot: { value: { defaultHarnessId: "local-default", items: [{ harnessId: "local-default", name: "Local fixture", kind: "local", status: "connected" }] } } }) }));
      } else if (frame.type === "request" && key) {
        (calls[key] ??= []).push(frame.body === undefined ? undefined : JSON.parse(frame.body));
        const response = responses[key];
        if (response === undefined) return;
        socket.send(JSON.stringify(response instanceof Error
          ? { type: "response", id: frame.id, ok: false, error: response.message }
          : { type: "response", id: frame.id, ok: true, result: JSON.stringify(response) }));
      } else server.send(raw);
    });
  });
  return calls;
}

export { expect, test } from "./fixtures.ts";

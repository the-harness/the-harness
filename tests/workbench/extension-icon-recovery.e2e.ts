import { parseJsonFrame, stringifyJsonFrame } from "../helpers/transport-frames.ts";
import { expect, test, waitForWorkbench } from "./fixtures.ts";

test("extension icons fall back after image errors and recover when the synced URL changes", async ({ page }) => {
  let publishIcon: ((url: string) => void) | undefined;
  await page.route("**/extension-icon-missing.svg", (route) => route.fulfill({ status: 404 }));
  await page.route("**/extension-icon-loaded.svg", (route) => route.fulfill({
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#007acc"/></svg>',
  }));
  await page.routeWebSocket((url) => url.pathname === "/api/transport/ws", (socket) => {
    const server = socket.connectToServer();
    let streamId: string | undefined;
    socket.onMessage((raw) => {
      const frame = parseJsonFrame(raw);
      if (frame.type === "stream:open" &&
        frame.path === "/@scope/harness%3Aextensions/stream/state-sync:extensions.extensions") streamId = frame.id;
      server.send(raw);
    });
    server.onMessage((raw) => {
      const frame = parseJsonFrame(raw);
      if (frame.type !== "stream:data" || frame.id !== streamId || frame.data.type !== "snapshot") {
        socket.send(raw);
        return;
      }
      frame.data.snapshot.value = [{
        id: "audit.design-tools", name: "Design Tools", version: "1.2.3", activeVersion: "1.2.3",
        description: "Design tokens, previews and workspace helpers",
        source: { $variants: ["harness:extensions:folder"], path: "/workspace/extensions/design-tools" },
        enabled: true, state: "enabled", iconUrl: "/extension-icon-missing.svg",
      }];
      publishIcon = (url) => {
        frame.data.snapshot.value[0].iconUrl = url;
        socket.send(stringifyJsonFrame(frame));
      };
      socket.send(stringifyJsonFrame(frame));
    });
  });

  await page.goto("/");
  await waitForWorkbench(page);
  await page.getByRole("button", { name: "Extensions", exact: true }).click();
  const target = page.getByRole("button", { name: "Open details for Design Tools", exact: true });
  await target.click();
  const details = page.locator(".extension-details");
  await expect(details.getByRole("heading", { name: "Design Tools", exact: true })).toBeVisible();
  const icons = target.locator(".extension-row-icon").or(details.locator(".extension-icon"));
  await expect(icons).toHaveCount(2);
  await expect(icons.locator("img")).toHaveCount(0);
  await expect(icons.locator(".i-codicon-folder-library")).toHaveCount(2);
  await expect(target.locator(".extension-row-name")).toHaveAttribute("title", "Design Tools");
  await expect(target.locator(".extension-row-description")).toHaveAttribute("title", "Design tokens, previews and workspace helpers");

  publishIcon!("/extension-icon-loaded.svg");
  await expect(icons.locator("img")).toHaveCount(2);
  await expect.poll(() => icons.locator("img").evaluateAll((images) =>
    images.every((image) => (image as HTMLImageElement).naturalWidth > 0),
  )).toBe(true);
  await expect(icons.locator(".i-codicon-folder-library")).toHaveCount(0);

  publishIcon!("/extension-icon-missing.svg");
  await expect(icons.locator("img")).toHaveCount(0);
  await expect(icons.locator(".i-codicon-folder-library")).toHaveCount(2);
  await details.getByRole("button", { name: "Disable", exact: true }).focus();
  await expect(details.getByRole("button", { name: "Disable", exact: true })).toBeFocused();
});

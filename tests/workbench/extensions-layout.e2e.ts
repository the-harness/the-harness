import { parseJsonFrame, stringifyJsonFrame } from "../helpers/transport-frames.ts";
import { expect, test, waitForWorkbench } from "./fixtures.ts";

async function openDetails(page: import("@playwright/test").Page) {
  await page.route("**/wide-extension-icon.svg", route => route.fulfill({
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"><rect width="40" height="40" fill="red"/><rect x="40" width="40" height="40" fill="lime"/><rect x="80" width="40" height="40" fill="blue"/></svg>',
  }));
  await page.routeWebSocket(url => url.pathname === "/api/transport/ws", socket => {
    const server = socket.connectToServer();
    let streamId: string | undefined;
    socket.onMessage(raw => {
      const frame = parseJsonFrame(raw);
      if (frame.type === "stream:open" && frame.path === "/@scope/harness%3Aextensions/stream/state-sync:extensions.extensions") streamId = frame.id;
      server.send(raw);
    });
    server.onMessage(raw => {
      const frame = parseJsonFrame(raw);
      if (frame.type === "stream:data" && frame.id === streamId && frame.data.type === "snapshot") {
        frame.data.snapshot.value = [{
          id: "audit.layout", name: "Landscape Extension", version: "1.0.0+" + "build".repeat(70),
          activeVersion: "1.0.0", description: "Complete landscape icon and long build version",
          source: { $variants: ["harness:extensions:folder"], path: "/workspace/extensions/landscape" },
          enabled: true, state: "enabled", iconUrl: "/wide-extension-icon.svg",
        }];
        socket.send(stringifyJsonFrame(frame));
      } else socket.send(raw);
    });
  });
  await page.goto("/");
  await waitForWorkbench(page);
  await page.getByRole("button", { name: "Extensions", exact: true }).click();
  await page.getByRole("button", { name: "Open details for Landscape Extension", exact: true }).click();
  await expect(page.locator(".extension-icon img")).toBeVisible();
}

test("extension details wrap long build versions within the editor", async ({ page }) => {
  await openDetails(page);
  const details = page.locator(".extension-details");
  if (process.env.HARNESS_EVIDENCE_DIR) await page.screenshot({ path: process.env.HARNESS_EVIDENCE_DIR + "/extensions-version.png" });
  await expect.poll(() => details.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  const version = details.locator(".extension-title > span");
  await expect.poll(() => version.evaluate(el => el.getBoundingClientRect().right <= el.closest("article")!.getBoundingClientRect().right)).toBe(true);
});

test("extension icons preserve the full landscape image in rows and details", async ({ page }) => {
  await openDetails(page);
  const icons = page.getByRole("button", { name: "Open details for Landscape Extension", exact: true }).locator("img").or(page.locator(".extension-icon-img"));
  await expect(icons).toHaveCount(2);
  for (const icon of await icons.all()) await expect(icon).toHaveCSS("object-fit", "contain");
});

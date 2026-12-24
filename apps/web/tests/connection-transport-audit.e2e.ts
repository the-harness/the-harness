import { test, expect, evidence, mount, invoke } from "./auth-connection-audit-support.ts";

test("an initially offline connection reconnects when the network returns", async ({ page, preview }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => false, configurable: true }));
  await page.routeWebSocket("**/api/transport/ws", () => {});
  await mount(page, preview, "connection");
  await invoke(page, "startConnection");
  await page.getByRole("button", { name: "Harness connection", exact: true }).click();
  await page.evaluate(() => { Object.defineProperty(navigator, "onLine", { get: () => true }); window.dispatchEvent(new Event("online")); });
  await page.waitForTimeout(200);
  await evidence(page, "initial-offline-recovery");
  await expect(page.locator(".connection-details-phase")).toHaveText("Connected");
});

test("a stalled WebSocket handshake offers retry after timing out", async ({ page, preview }) => {
  await page.addInitScript(() => {
    class StalledSocket extends EventTarget {
      static OPEN = 1;
      static CONNECTING = 0;
      static CLOSING = 2;
      static CLOSED = 3;
      readyState = 0;
      close() { this.readyState = 3; this.dispatchEvent(new CloseEvent("close", { code: 1006 })); }
      send() {}
    }
    window.WebSocket = StalledSocket as unknown as typeof WebSocket;
    const nativeSetTimeout = window.setTimeout.bind(window);
    window.setTimeout = ((fn: TimerHandler, timeout?: number, ...args: unknown[]) => nativeSetTimeout(fn, timeout === 15_000 ? 100 : timeout, ...args)) as typeof setTimeout;
  });
  await mount(page, preview, "connection");
  await page.evaluate(async (fixture) => { void (await import(fixture)).startConnection(); }, "/tests/auth-connection-audit.fixture.ts");
  await page.getByRole("button", { name: "Harness connection", exact: true }).click();
  await page.waitForTimeout(200);
  await evidence(page, "handshake-timeout");
  await expect(page.locator(".connection-details-phase")).toHaveText("Disconnected");
  await expect(page.getByRole("button", { name: "Retry connection", exact: true })).not.toHaveAttribute("aria-disabled", "true");
  await expect(page.getByText("Connection timed out", { exact: true })).toBeVisible();
});

import { parseJsonFrame, stringifyJsonFrame } from "../helpers/transport-frames.ts";
import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";

async function evidence(page: Page, name: string) {
  if (process.env.HARNESS_EVIDENCE_DIR) await page.screenshot({ path: `${process.env.HARNESS_EVIDENCE_DIR}/${name}.png`, animations: "disabled" });
}

async function openExtensions(page: Page, options: { installed?: boolean; brokenIcon?: boolean; failMarketplace?: boolean; state?: string; longVersion?: boolean } = {}) {
  const version = options.longVersion ? "1.0.0+" + "release".repeat(40) : "1.0.0";
  const iconUrl = options.brokenIcon ? "/audit-missing-icon.svg" : "/audit-landscape-icon.svg";
  let requests = 0;
  await page.route("**/audit-*-icon.svg", route => options.brokenIcon ? route.fulfill({ status: 404, body: "missing" }) : route.fulfill({
    contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"><rect width="40" height="40" fill="red"/><rect x="40" width="40" height="40" fill="lime"/><rect x="80" width="40" height="40" fill="blue"/></svg>',
  }));
  await page.routeWebSocket(url => url.pathname === "/api/transport/ws", socket => {
    const server = socket.connectToServer();
    const streamPaths = new Map<string, string>();
    socket.onMessage(raw => {
      const frame = parseJsonFrame(raw);
      if (frame.type === "request" && frame.route === "rpc:kimiPlugins.listMarketplace") {
        requests++;
        socket.send(stringifyJsonFrame(options.failMarketplace && requests <= 2
          ? { type: "response", id: frame.id, ok: false, error: { message: "Marketplace temporarily unavailable" } }
          : { type: "response", id: frame.id, ok: true, result: [{ id: "audit", displayName: "Audit Extension", source: "https://example.test/audit", version, iconUrl, description: "Audit extension description" }] }));
        return;
      }
      if (frame.type === "stream:open") streamPaths.set(frame.id, frame.route);
      server.send(raw);
    });
    server.onMessage(raw => {
      const frame = parseJsonFrame(raw);
      if (frame.type === "stream:data" && frame.data.type === "snapshot" && streamPaths.get(frame.id) === "stream:state-sync:extensions.extensions") {
        frame.data.snapshot.value = options.installed ? [{
          id: "kimi:audit", name: "Audit Extension", version, activeVersion: "1.0.0", enabled: options.state !== "disabled", state: options.state ?? "enabled", iconUrl,
          description: "Audit extension description", source: { $variants: ["harness:kimi-plugins:source"], location: "https://example.test/audit" },
        }] : [];
        socket.send(stringifyJsonFrame(frame));
      } else socket.send(raw);
    });
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await waitForWorkbench(page);
  await page.getByRole("button", { name: "Extensions", exact: true }).click();
  await page.evaluate(async () => (await import("/tests/extensions-marketplace-audit.fixture.ts")).installMenus());
  if (options.failMarketplace) await expect(page.locator(".marketplace-error")).toBeVisible();
  else await expect(page.locator(".extension-row")).toHaveCount(options.installed ? 2 : 1);
}

async function openMarketplace(page: Page) {
  await page.evaluate(async () => (await import("/tests/extensions-marketplace-audit.fixture.ts")).openMarketplace());
  await expect(page.locator(".extension-details")).toBeVisible();
  await expect(page.locator(".marketplace-loading")).toHaveCount(0);
}

test("extension primary submenus remain reachable in installed rows", async ({ page }) => {
  await openExtensions(page, { installed: true });
  const row = page.locator(".extension-row").first();
  await row.getByRole("button", { name: "Manage Audit Extension", exact: true }).click();
  await evidence(page, "extension-primary-submenu");
  await expect(page.getByRole("menuitem", { name: "Primary Tools", exact: true })).toBeVisible();
  await page.getByRole("menuitem", { name: "Primary Tools", exact: true }).hover();
  await page.getByRole("menuitem", { name: "Inspect Extension", exact: true }).click();
  await expect.poll(() => page.evaluate(async () => (await import("/tests/extensions-marketplace-audit.fixture.ts")).callCount())).toBe(1);
});

test("marketplace installed management submenus run their children", async ({ page }) => {
  await openExtensions(page, { installed: true }); await openMarketplace(page);
  await page.locator(".extension-details").getByRole("button", { name: "Manage Tools", exact: true }).click();
  await evidence(page, "marketplace-submenu");
  await expect(page.getByRole("menuitem", { name: "Inspect Extension", exact: true })).toBeVisible();
  await page.getByRole("menuitem", { name: "Inspect Extension", exact: true }).click();
  await expect.poll(() => page.evaluate(async () => (await import("/tests/extensions-marketplace-audit.fixture.ts")).callCount())).toBe(1);
});

test("marketplace versions wrap inside narrow editor details", async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 900 });
  await openExtensions(page, { longVersion: true }); await openMarketplace(page);
  await expect(page.locator(".extension-title > span")).toHaveText(/^1.0.0/);
  await evidence(page, "marketplace-version");
  await expect.poll(() => page.locator(".extension-details").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("marketplace details preserve landscape extension icons", async ({ page }) => {
  await openExtensions(page); await openMarketplace(page);
  await expect(page.locator(".extension-icon-img")).toBeVisible();
  await evidence(page, "marketplace-icon-fit");
  await expect(page.locator(".extension-icon-img")).toHaveCSS("object-fit", "contain");
});

test("marketplace details replace failed icons with the extension fallback", async ({ page }) => {
  await openExtensions(page, { brokenIcon: true }); await openMarketplace(page);
  await expect.poll(() => page.locator(".extension-icon img").evaluateAll(els => els.every(el => (el as HTMLImageElement).complete))).toBe(true);
  await evidence(page, "marketplace-icon-fallback");
  await expect(page.locator(".extension-icon img")).toHaveCount(0);
  await expect(page.locator(".extension-icon .i-codicon-extensions")).toBeVisible();
});

test("marketplace request failures offer an actionable retry", async ({ page }) => {
  await openExtensions(page, { failMarketplace: true }); await openMarketplace(page);
  await evidence(page, "marketplace-retry");
  const details = page.locator(".extension-details");
  await expect(details.getByRole("alert")).toContainText("Marketplace temporarily unavailable");
  await details.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(details.getByRole("heading", { name: "Audit Extension", exact: true })).toBeVisible();
});

test("installed marketplace rows expose disabled extension state", async ({ page }) => {
  await openExtensions(page, { installed: true, state: "disabled" });
  const rows = page.locator(".extension-row");
  await expect(rows).toHaveCount(2);
  await evidence(page, "marketplace-disabled-state");
  await expect(rows.nth(1).locator(".extension-row-description")).toHaveText("Disabled");
});

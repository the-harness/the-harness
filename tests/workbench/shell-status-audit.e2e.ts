import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "./fixtures.ts";

test.setTimeout(120_000);

const artifacts = new URL("../../temp/artifacts/web-ux-audit-shell/", import.meta.url).pathname;
mkdirSync(artifacts, { recursive: true });
const stage = process.env.SHELL_AUDIT_STAGE ?? "after";
async function capture(page: Page, name: string) {
  await page.screenshot({ path: `${artifacts}${name}-${stage}.png` });
}
async function start(page: Page) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#app[data-v-app] .app-shell")).toBeVisible({ timeout: 90_000 });
  await page.evaluate(async () => (await import("/tests/shell-audit.fixture.ts")).showWelcome());
  await expect(page.getByText("Welcome to Harness", { exact: true })).toBeVisible();
}
async function status(page: Page, options: {id: string; text: string; tooltip?: string; command?: boolean; background?: "warning" | "error"}) {
  await page.evaluate(async (options) => (await import("/tests/shell-audit.fixture.ts")).addStatus(options), options);
}

test("warning status commands keep visible hover feedback", async ({ page }) => {
  await start(page); await status(page, {id: "audit-warning", text: "Review warning", command: true, background: "warning"});
  const item = page.getByRole("button", { name: "Review warning", exact: true });
  const normal = await item.evaluate((element) => getComputedStyle(element).backgroundColor);
  await item.hover(); await capture(page, "status-hover");
  expect(await item.evaluate((element) => getComputedStyle(element).backgroundColor)).not.toBe(normal);
});

test("icon-only contributed status buttons have an accessible name", async ({ page }) => {
  await start(page); await status(page, {id: "audit-icon", text: "$(sync)", command: true});
  const item = page.locator("footer.statusbar button").filter({ has: page.locator(".i-codicon-sync") });
  await item.focus(); await capture(page, "status-icon-label");
  await expect(item).toHaveAccessibleName(/sync/i);
});

test("removing a focused contributed status item retains status bar keyboard focus", async ({ page }) => {
  await start(page); await status(page, {id: "audit-disappear", text: "Temporary status", command: true});
  await page.getByRole("button", { name: "Temporary status", exact: true }).focus();
  await page.evaluate(async () => (await import("/tests/shell-audit.fixture.ts")).hideStatus("audit-disappear"));
  await expect(page.getByRole("button", { name: "Temporary status", exact: true })).toHaveCount(0);
  await capture(page, "status-disappear-focus");
  await expect(page.locator("footer.statusbar")).toBeFocused();
});

test("dense icon statuses stay reachable without widening the workbench", async ({ page }) => {
  await page.setViewportSize({width:375,height:700}); await start(page);
  for (let i = 0; i < 15; i++) await status(page, {id: `audit-dense-${i}`, text: `$(sync) ${i}`, command: true});
  const last = page.getByRole("button", { name: "14", exact: true });
  await last.focus(); await capture(page, "status-dense");
  await expect(last).toBeInViewport({ratio:1});
  expect(await last.evaluate(element => { const icon = element.querySelector(".status-icon")!.getBoundingClientRect(); const box = element.getBoundingClientRect(); return icon.left >= box.left && icon.right <= box.right; })).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test("finishing the last active conversation keeps a visible keyboard focus target", async ({ page }) => {
  let activity: {client: import("@playwright/test").WebSocketRoute; id: string} | undefined;
  const snapshots = new Map<string, object>([
    ["stream:state-sync:sessions.items", {rev:0, items:[{id:"audit-running", title:"Audit task", workspaceId:"audit-workspace",time:"Now"}]}],
    ["stream:state-sync:session-status.active", {entries:{"audit-running":{$variants:["core:session-status:running"],step:"Working"}}}],
  ]);
  await page.routeWebSocket("**/api/transport/ws", client => {
    const server = client.connectToServer(); const intercepted = new Set<string>();
    client.onMessage(message => {
      const data = JSON.parse(message.toString()); const snapshot = data.type === "stream:open" && snapshots.get(data.route);
      if (snapshot) {
        intercepted.add(data.id); client.send(JSON.stringify({type:"stream:data",id:data.id,data:{type:"snapshot",snapshot}}));
        if (data.route === "stream:state-sync:session-status.active") activity = {client,id:data.id};
      } else if (data.type !== "stream:close" || !intercepted.delete(data.id)) server.send(message);
    });
  });
  await start(page);
  const trigger = page.getByRole("button",{name:"Conversation activity",exact:true}); await expect(trigger).toBeVisible();
  await trigger.focus();
  activity!.client.send(JSON.stringify({type:"stream:data",id:activity!.id,data:{type:"frame",frame:{type:"patch",delete:["audit-running"]}}}));
  await expect(trigger).toHaveCount(0); await capture(page,"conversation-complete-focus");
  expect(await page.evaluate(() => !!document.activeElement?.closest("footer.statusbar"))).toBe(true);
});


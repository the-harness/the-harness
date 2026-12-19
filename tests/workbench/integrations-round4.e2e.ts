import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "./fixtures.ts";

const fixture = "/tests/integrations-round4.fixture.ts";
async function open(page: Page, view: string) {
  await page.goto(`/tests/integrations-round4.fixture.html?view=${view}`);
  await expect(page.locator("#app[data-v-app] main")).toBeVisible();
}
async function capture(page: Page, name: string) {
  const directory = `${process.env.INTEGRATIONS_EVIDENCE ?? "temp/artifacts/web-ux-dec08/ux100-integrations"}/${process.env.UX_BEFORE ? "before" : "after"}`;
  mkdirSync(directory, { recursive: true });
  await page.screenshot({ path: `${directory}/${name}.png`, animations: "disabled" });
}
async function call(page: Page, name: string, ...args: unknown[]) {
  return page.evaluate(async ({ fixture, name, args }) => (await import(fixture))[name](...args), { fixture, name, args });
}

test("MCP keeps the editor attached and JSON locked during save", async ({ page }) => {
  await open(page, "mcp");
  await page.getByRole("button", { name: "Edit server", exact: true }).click();
  await page.getByRole("tab", { name: "JSON", exact: true }).click();
  await page.getByRole("button", { name: "Save Changes", exact: true }).click();
  await expect(page.getByRole("button", { name: "Saving…", exact: true })).toBeVisible();
  await capture(page, "mcp-pending-save");
  await expect(page.getByRole("button", { name: "Back to MCP servers", exact: true })).toBeDisabled();
  await expect(page.getByRole("textbox", { name: "MCP JSON configuration", exact: true })).toBeDisabled();
  await expect(page.getByRole("tab", { name: "Form", exact: true })).toBeDisabled();
});

test("MCP segmented choices support arrow keys and a single tab stop", async ({ page }) => {
  await open(page, "mcp");
  await page.getByRole("button", { name: "Add Server", exact: true }).click();
  const stdio = page.getByRole("radio", { name: "Stdio", exact: true });
  await stdio.focus();
  await stdio.press("ArrowRight");
  await capture(page, "mcp-transport-keyboard");
  await expect(page.getByRole("radio", { name: "HTTP", exact: true })).toBeFocused();
  await expect(page.getByRole("radio", { name: "HTTP", exact: true })).toHaveAttribute("aria-checked", "true");
  await expect(stdio).toHaveAttribute("tabindex", "-1");
  const form = page.getByRole("tab", { name: "Form", exact: true });
  await form.focus();
  await form.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "JSON", exact: true })).toBeFocused();
  await expect(page.getByRole("textbox", { name: "MCP JSON configuration" })).toBeVisible();
});

test("MCP long server and tool names fit a narrow settings panel", async ({ page }) => {
  await open(page, "mcp-long");
  await page.locator(".mcp-row-toggle").click();
  await capture(page, "mcp-long-content");
  await expect.poll(() => page.locator(".mcp-settings").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect.poll(() => page.locator(".mcp-row-title strong").evaluate(el => el.getBoundingClientRect().width > 50)).toBe(true);
});

test("ACP unchanged multiline environment values survive unrelated edits", async ({ page }) => {
  await open(page, "acp-env");
  await page.getByLabel("Name", { exact: true }).fill("Renamed agent");
  await page.getByRole("button", { name: "Save Changes", exact: true }).click();
  await capture(page, "acp-multiline-env");
  await expect(page.getByRole("status", { name: "Saved configuration" })).toContainText('"CERT":"first line\\nsecond line"');
});

test("ACP initial load failures provide a retry action", async ({ page }) => {
  await open(page, "acp-error");
  await expect(page.getByRole("alert")).toContainText("Agent catalog unavailable");
  await capture(page, "acp-load-retry");
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByRole("button", { name: "Configure Custom agent", exact: true })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("ACP ignores list results superseded by a newer revision", async ({ page }) => {
  await open(page, "acp-race");
  await expect(page.getByRole("button", { name: "Configure Custom agent" })).toBeVisible();
  await call(page, "refreshAcp");
  await expect.poll(() => call(page, "callCount", "acp-list")).toBe(1);
  await call(page, "refreshAcp");
  await expect.poll(() => call(page, "callCount", "acp-list")).toBe(2);
  const agent = (name: string) => [{ id: "custom", name, command: "agent", args: [], permissionMode: "ask", revision: "2" }];
  await call(page, "complete", "acp-list", 1, agent("Latest agent"));
  await expect(page.getByRole("button", { name: "Configure Latest agent" })).toBeVisible();
  await call(page, "complete", "acp-list", 0, agent("Old agent"));
  await capture(page, "acp-latest-revision");
  await expect(page.getByRole("button", { name: "Configure Latest agent" })).toBeVisible();
});

test("Kimi simultaneous installs retain each row's pending state", async ({ page }) => {
  await open(page, "marketplace");
  const rows = page.locator(".extension-row");
  await rows.nth(0).getByRole("button", { name: "Install", exact: true }).click();
  await rows.nth(1).getByRole("button", { name: "Install", exact: true }).click();
  await expect.poll(() => call(page, "callCount", "install")).toBe(2);
  await capture(page, "kimi-parallel-installs");
  await expect(rows.nth(0).getByRole("button", { name: "Installing…", exact: true })).toBeDisabled();
  await call(page, "complete", "install", 1, undefined);
  await expect(rows.nth(1).getByRole("button", { name: "Install", exact: true })).toBeEnabled();
  await expect(rows.nth(0).getByRole("button", { name: "Installing…", exact: true })).toBeDisabled();
});

test("Kimi capability toggle prevents repeat requests while pending", async ({ page }) => {
  await open(page, "capabilities");
  await page.getByRole("button", { name: "Disable", exact: true }).click();
  await expect.poll(() => call(page, "callCount", "toggle-mcp")).toBe(1);
  await capture(page, "kimi-toggle-pending");
  await expect(page.getByRole("button", { name: /Disable|Updating/ })).toBeDisabled();
  await call(page, "complete", "toggle-mcp", 0, undefined);
  await expect(page.getByRole("button", { name: "Disable", exact: true })).toBeEnabled();
});

test("Kimi marketplace ignores results for a superseded catalog URL", async ({ page }) => {
  await open(page, "marketplace");
  await expect(page.getByRole("button", { name: "Open details for alpha extension" })).toBeVisible();
  await call(page, "changeMarketplaceUrl");
  await expect.poll(() => call(page, "callCount", "marketplace")).toBe(1);
  await call(page, "changeMarketplaceUrl");
  await expect.poll(() => call(page, "callCount", "marketplace")).toBe(2);
  const entry = (name: string) => [{ id: name, displayName: name, source: `https://example.test/${name}` }];
  await call(page, "complete", "marketplace", 1, entry("Latest catalog"));
  await expect(page.getByRole("button", { name: "Open details for Latest catalog" })).toBeVisible();
  await call(page, "complete", "marketplace", 0, entry("Old catalog"));
  await capture(page, "kimi-latest-catalog");
  await expect(page.getByRole("button", { name: "Open details for Latest catalog" })).toBeVisible();
});

test("Kimi marketplace refresh failures remain visible with cached entries", async ({ page }) => {
  await open(page, "marketplace");
  await expect(page.getByRole("button", { name: "Open details for alpha extension" })).toBeVisible();
  await call(page, "changeMarketplaceUrl");
  await expect.poll(() => call(page, "callCount", "marketplace")).toBe(1);
  await call(page, "complete", "marketplace", 0, undefined, "New catalog is unavailable");
  await capture(page, "kimi-refresh-error");
  await expect(page.getByRole("alert")).toContainText("New catalog is unavailable");
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect.poll(() => call(page, "callCount", "marketplace")).toBe(2);
});

test("Kimi marketplace details refresh after the catalog URL changes", async ({ page }) => {
  await open(page, "marketplace-details");
  await expect(page.getByRole("heading", { name: "alpha extension" })).toBeVisible();
  await call(page, "changeMarketplaceUrl");
  await capture(page, "kimi-detail-catalog-change");
  await expect.poll(() => call(page, "callCount", "marketplace")).toBe(1);
  await call(page, "complete", "marketplace", 0, [{ id: "alpha", displayName: "Updated alpha", source: "https://new.example.test/alpha" }]);
  await expect(page.getByRole("heading", { name: "Updated alpha" })).toBeVisible();
  await capture(page, "kimi-detail-catalog-change");
});

test("Kimi failed auto-update changes restore the saved checkbox state", async ({ page }) => {
  await open(page, "settings");
  const checkbox = page.getByRole("checkbox", { name: "Enable automatic updates" });
  await expect(checkbox).toBeChecked();
  await checkbox.uncheck();
  await expect.poll(() => call(page, "callCount", "config")).toBe(1);
  await call(page, "complete", "config", 0, undefined, "Cannot save auto-update setting");
  await capture(page, "kimi-auto-update-failure");
  await expect(checkbox).toBeChecked();
});

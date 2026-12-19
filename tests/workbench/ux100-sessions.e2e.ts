import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "./fixtures.ts";

const navigation = "/tests/ux100-session-navigation.fixture.html";
const search = "/tests/ux100-session-search.fixture.html";
async function capture(page: Page, name: string) {
  const dir = process.env.UX100_SESSION_EVIDENCE;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}.png` });
}
async function pinned(page: Page) {
  await page.goto(navigation);
  await expect(page.getByRole("tree", { name: "Conversations", exact: true })).toBeVisible();
  await page.evaluate(() => (window as any).navigationAudit.pin());
  return page.getByRole("list", { name: "Pinned conversations" });
}

test("a conversation click dispatches its open hook once, including reactivation", async ({ page }) => {
  await page.goto(navigation);
  const row = page.getByRole("treeitem", { name: /^Conversation 1,/ });
  await row.locator(".vc-tree-label").click();
  await capture(page, "single-navigation");
  expect(await page.evaluate(() => (window as any).navigationAudit.openCalls)).toEqual(["conversation-0"]);
  await row.locator(".vc-tree-label").click();
  expect(await page.evaluate(() => (window as any).navigationAudit.openCalls)).toEqual(["conversation-0", "conversation-0"]);
});

test("pinned rename reveals a conversation inside a collapsed workspace", async ({ page }) => {
  const list = await pinned(page);
  const workspace = page.getByRole("treeitem", { name: /^Harness project,/ });
  await workspace.locator(".vc-tree-twistie").click();
  await expect(workspace).toHaveAttribute("aria-expanded", "false");
  await list.getByRole("button", { name: "Conversation 1", exact: true }).press("Shift+F10");
  await page.getByRole("menuitem", { name: "Rename conversation", exact: true }).click();
  await capture(page, "pinned-rename-collapsed");
  const input = page.getByRole("textbox", { name: "Conversation title", exact: true });
  await expect(input).toBeFocused({ timeout: 1500 });
  await input.fill("Renamed pinned conversation");
  await input.press("Enter");
  await expect(list.getByRole("button", { name: "Renamed pinned conversation", exact: true })).toBeVisible();
});

test("unpinning the focused shortcut returns focus to its conversation row", async ({ page }) => {
  const list = await pinned(page);
  const unpin = list.getByRole("button", { name: "Unpin conversation", exact: true });
  await unpin.focus();
  await unpin.press("Enter");
  await expect(list).toHaveCount(0);
  await capture(page, "unpin-focus");
  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  await expect(tree).toBeFocused({ timeout: 1500 });
  const row = tree.locator('[data-id="conversation-0"]');
  await expect(tree).toHaveAttribute("aria-activedescendant", (await row.getAttribute("id"))!);
});

test("the navigator rename shortcut also works from a pinned title", async ({ page }) => {
  const list = await pinned(page);
  await list.getByRole("button", { name: "Conversation 1", exact: true }).press("F2");
  await capture(page, "pinned-f2");
  await expect(page.getByRole("textbox", { name: "Conversation title", exact: true })).toBeFocused({ timeout: 1500 });
});

test("loading the last conversation page keeps keyboard navigation in the results", async ({ page }) => {
  await page.goto(search);
  await expect(page.getByRole("searchbox")).toBeVisible();
  await page.evaluate(() => (window as any).audit.paginate());
  await page.getByRole("button", { name: "Show more conversations…" }).press("Enter");
  await page.evaluate(() => (window as any).audit.resolvePage());
  await expect(page.getByText("Third conversation", { exact: true })).toBeVisible();
  await capture(page, "last-conversation-page");
  await expect(page.getByRole("button", { name: "Third conversation", exact: true })).toBeFocused({ timeout: 1500 });
});

test("loading the last match page keeps keyboard navigation on the new hit", async ({ page }) => {
  await page.goto(search);
  await expect(page.getByRole("searchbox")).toBeVisible();
  await page.getByRole("button", { name: "Show more matches…" }).press("Enter");
  await page.evaluate(() => (window as any).audit.resolveHits());
  const hit = page.getByRole("button", { name: "you Additional matching message", exact: true });
  await expect(hit).toBeVisible();
  await capture(page, "last-match-page");
  await expect(hit).toBeFocused({ timeout: 1500 });
});

test("clearing a workspace filter keeps focus on its picker", async ({ page }) => {
  await page.goto(search);
  await expect(page.getByRole("searchbox")).toBeVisible();
  await page.getByRole("button", { name: "Toggle Search Details", exact: true }).click();
  await page.getByRole("combobox", { name: "Workspace filter", exact: true }).click();
  await page.getByRole("option", { name: "Default", exact: true }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Clear", exact: true }).press("Enter");
  await capture(page, "clear-workspace-filter");
  await expect(page.getByRole("combobox", { name: "Workspace filter", exact: true })).toBeFocused({ timeout: 1500 });
});

test("IME input preserves results until composition finishes", async ({ page }) => {
  await page.goto(search);
  await expect(page.getByRole("searchbox")).toBeVisible();
  const input = page.getByRole("searchbox");
  await expect(page.getByText("Matching message", { exact: true })).toBeVisible();
  await input.dispatchEvent("compositionstart");
  const remainingResults = await input.evaluate((element: HTMLInputElement) => {
    element.value = "input";
    element.dispatchEvent(new InputEvent("input", { bubbles: true, data: "input", isComposing: true }));
    return (window as any).audit.search.results.value.length;
  });
  await capture(page, "ime-input");
  expect(remainingResults).toBe(2);
  await expect(page.getByText("Matching message", { exact: true })).toBeVisible({ timeout: 1500 });
  await input.dispatchEvent("compositionend");
  await expect(input).toHaveValue("input");
  await expect.poll(() => page.evaluate(() => (window as any).audit.streamCalls())).toBe(1);
});

test("a known exact match count is not shown as an unknown lower bound", async ({ page }) => {
  await page.goto(search);
  await expect(page.getByRole("searchbox")).toBeVisible();
  await page.evaluate(() => (window as any).audit.exactCount());
  await capture(page, "exact-hit-count");
  await expect(page.locator(".search-count-badge")).toHaveText("35", { timeout: 1500 });
  await expect(page.getByRole("button", { name: "Show more matches…" })).toBeVisible();
});

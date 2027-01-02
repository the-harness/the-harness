import { mockTerminalTransport } from "./terminal-transport.ts";
import { expect, test, type Page } from "./fixtures.ts";

const terminals = ["First shell", "Second shell"].map((title, index) => ({
  id: `polish-terminal-${index}`,
  title,
  cwd: "/workspace",
  pid: index + 1,
  cols: 80,
  rows: 24,
  exited: false,
  exitCode: null,
}));

const killedByPage = new WeakMap<Page, string[]>();
test.beforeEach(async ({ page }) => {
  const killed: string[] = [];
  killedByPage.set(page, killed);
  await mockTerminalTransport(page, {
    list: () => terminals,
    kill: (id) => { killed.push(id); },
  });
});

test("terminal row actions are visible to keyboard users and kill only the requested shell", async ({
  page,
}) => {
  const killed = killedByPage.get(page)!;
  await page.goto("/");
  await page.getByRole("button", { name: "Toggle bottom panel", exact: true }).click();
  const first = page.getByRole("button", { name: "First shell", exact: true });
  const second = page.getByRole("button", { name: "Second shell", exact: true });
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await second.focus();
  await page.keyboard.press("Tab");
  const kill = page
    .getByRole("group", { name: "Second shell", exact: true })
    .getByRole("button", { name: "Kill Terminal", exact: true });
  await expect(kill).toBeFocused();
  await expect(kill).toHaveCSS("opacity", "1");
  await kill.press("Enter");
  await expect(second).toHaveCount(0);
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".xterm-helper-textarea:visible")).toBeFocused();
  expect(killed).toEqual(["polish-terminal-1"]);
  await expect(page.locator("button button")).toHaveCount(0);

  const lastKill = page.getByRole("button", { name: "Kill Terminal", exact: true }).first();
  await lastKill.focus();
  await lastKill.press("Enter");
  await expect(first).toHaveCount(0);
  await expect(page.getByRole("button", { name: "New Terminal", exact: true })).toBeFocused();
  expect(killed).toEqual(["polish-terminal-1", "polish-terminal-0"]);
});

test("Escape closes terminal search from every search action and restores terminal focus", async ({
  page,
}) => {
  await page.goto("/tests/mount.html?entry=/tests/ui-terminal-panel.fixture.ts");
  const search = page.getByRole("search", { name: "Terminal search" });
  const actions = ["Previous Match", "Next Match", "Close terminal search"];
  for (let index = 0; index < actions.length; index += 1) {
    await page.locator(".xterm-helper-textarea:visible").press("ControlOrMeta+f");
    await expect(search.getByRole("textbox")).toBeFocused();
    await search.getByRole("textbox").fill("Terminal");
    for (let step = 0; step <= index; step += 1) await page.keyboard.press("Tab");
    const action = search.getByRole("button", { name: actions[index], exact: true });
    await expect(action).toBeFocused();
    await action.press("Escape");
    await expect(search).toHaveCount(0);
    await expect(page.locator(".xterm-helper-textarea:visible")).toBeFocused();
  }
});

test("terminal context menus target the clicked shell and restore focus after killing it", async ({ page }) => {
  const killed = killedByPage.get(page)!;
  await page.goto("/tests/mount.html?entry=/tests/ui-terminal-panel.fixture.ts");
  const first = page.getByRole("button", { name: "First shell", exact: true });
  const second = page.getByRole("button", { name: "Second shell", exact: true });
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await second.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Kill Terminal", exact: true }).click();
  await expect(second).toHaveCount(0);
  await expect(first).toHaveAttribute("aria-pressed", "true");
  expect(killed).toEqual(["polish-terminal-1"]);
  await expect(page.locator(".xterm-helper-textarea:visible")).toBeFocused();
});

test("terminal content supports keyboard menus, selection and find without overriding search input menus", async ({ page }) => {
  await page.goto("/tests/mount.html?entry=/tests/ui-terminal-panel.fixture.ts");
  const input = page.locator(".xterm-helper-textarea:visible");
  await input.focus();
  await input.press("Shift+F10");
  const menu = page.getByRole("menu", { name: "Terminal actions", exact: true });
  await expect(menu.getByRole("menuitem", { name: "New Terminal", exact: true })).toBeFocused();
  await expect(menu.getByRole("menuitem", { name: "Copy", exact: true })).toBeDisabled();
  await menu.getByRole("menuitem", { name: "Select All", exact: true }).click();
  await expect(input).toBeFocused();
  await input.press("Shift+F10");
  await expect(menu.getByRole("menuitem", { name: "Copy", exact: true })).toBeEnabled();
  await menu.getByRole("menuitem", { name: "Find…", exact: true }).click();
  const search = page.getByRole("search", { name: "Terminal search" }).getByRole("textbox");
  await expect(search).toBeFocused();
  await search.click({ button: "right" });
  await expect(menu).toBeHidden();
  await search.press("Escape");
  await expect(input).toBeFocused();
});

test("terminal search stays usable after narrowing the panel", async ({ page }) => {
  await page.setViewportSize({ width: 520, height: 360 });
  await page.goto("/tests/mount.html?entry=/tests/ui-terminal-panel.fixture.ts");
  await page.locator(".xterm-helper-textarea:visible").press("ControlOrMeta+f");
  const search = page.getByRole("search", { name: "Terminal search" });
  await page.setViewportSize({ width: 320, height: 360 });
  await expect.poll(() => search.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const panel = element.parentElement!.getBoundingClientRect();
    return bounds.left >= panel.left && bounds.right <= panel.right;
  })).toBe(true);
  const query = search.getByRole("textbox");
  await query.click({ position: { x: 4, y: 4 } });
  await query.fill("Terminal");
  await expect(query).toHaveValue("Terminal");
  await search.getByRole("button", { name: "Close terminal search" }).click();
  await expect(search).toHaveCount(0);
  await expect(page.locator(".xterm-helper-textarea:visible")).toBeFocused();
});

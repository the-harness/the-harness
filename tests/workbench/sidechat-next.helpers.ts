import { expect, waitForWorkbench, type Locator, type Page } from "./fixtures.ts";
import { installSidechatBackend } from "./sidechat-next-backend.ts";

const artifacts = "temp/artifacts/web-ux-next/sidechat";
export const phase = process.env.WEB_UX_PHASE ?? "after";

export async function screenshot(page: Page, name: string) {
  await page.screenshot({ path: `${artifacts}/${name}-${phase}.png` });
}

export async function withConversation(page: Page, run: (main: Locator, input: Locator, rootId: string) => Promise<void>) {
  await installSidechatBackend(page);
  await page.goto("/");
  await waitForWorkbench(page);
  const main = page.locator(".chat-panel:not([data-chat-tab-id])");
  const input = main.getByRole("textbox", { name: "Message Harness", exact: true });
  await expect(main.getByText("A complete answer to carry back.", { exact: true })).toBeVisible();
  await run(main, input, "audit-root");
}

export async function openSide(page: Page, input: Locator) {
  const before = await page.getByRole("tab").count();
  await input.fill("/side");
  await input.press("Enter");
  await expect(page.getByRole("tab")).toHaveCount(before + 1);
  const active = page.locator(".dv-active-group .chat-panel[data-chat-tab-id]");
  const tabId = await active.getAttribute("data-chat-tab-id");
  const panel = page.locator(`.chat-panel[data-chat-tab-id="${tabId}"]`);
  const composer = panel.getByRole("textbox", { name: "Message Harness", exact: true });
  await expect(composer).toBeFocused();
  const sessionId = await page.evaluate(async (tabId) =>
    (await import("/tests/sidechat.fixture.ts")).sessionForTab(tabId), tabId!);
  return { panel, composer, sessionId, tabId };
}

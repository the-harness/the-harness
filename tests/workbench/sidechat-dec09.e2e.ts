import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";
import { installSidechatBackend } from "./sidechat-next-backend.ts";

const phase = process.env.SIDECHAT_PHASE ?? "after";
async function capture(page: Page, name: string) {
  if (!process.env.SIDECHAT_CAPTURE) return;
  const folder = "temp/artifacts/web-ux-dec09-sidechat";
  mkdirSync(folder, { recursive: true });
  const path = `${folder}/${name}-${phase}.png`;
  await page.screenshot({ path, animations: "disabled" });
  writeFileSync(`${path}.json`, JSON.stringify({
    sourceCommit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    sourceChanges: execFileSync("git", ["diff", "--name-only"], { encoding: "utf8" }).trim(),
    url: page.url(), viewport: page.viewportSize(), capturedAt: new Date().toISOString(),
    backend: "Test WebSocket fixture supplies sessions, completed messages, and controlled fork replies; actual Vue workbench and browser interactions.",
    prerequisite: "session-pin isPinned uses .items.has(id) to bypass the independent baseline startup regression.",
  }, null, 2));
}

async function openConversation(page: Page, options: Parameters<typeof installSidechatBackend>[1] = {}) {
  const control = await installSidechatBackend(page, options);
  await page.goto("/");
  await waitForWorkbench(page);
  const main = page.locator(".chat-panel:not([data-chat-tab-id])");
  const composer = main.getByRole("textbox", { name: "Message Harness", exact: true });
  await expect(main.getByText("A complete answer to carry back.", { exact: true })).toBeVisible();
  return { control, main, composer };
}

test("invalid fork arguments preserve the command for correction", async ({ page }) => {
  const { composer } = await openConversation(page);
  await composer.fill("/fork unexpected");
  await composer.press("Enter");
  await expect(page.getByText("Use /fork without arguments.", { exact: true })).toBeVisible();
  await capture(page, "fork-invalid-arguments");
  await expect(composer).toHaveValue("/fork unexpected");
});

test("a failed fork preserves its command for retry", async ({ page }) => {
  const { composer } = await openConversation(page, { forkError: "Fork temporarily unavailable" });
  await composer.fill("/fork");
  await composer.press("Enter");
  await expect(page.getByText("Fork temporarily unavailable", { exact: true })).toBeVisible();
  await capture(page, "fork-failed-command");
  await expect(composer).toHaveValue("/fork");
});

test("the fork turn button exposes a pending request", async ({ page }) => {
  const { control, main } = await openConversation(page, { holdFork: true });
  await main.getByRole("button", { name: "Fork Session After This Turn", exact: true }).click();
  await expect.poll(control.pending).toBe(true);
  await capture(page, "fork-pending-button");
  await expect(main.getByRole("button", { name: "Forking session…", exact: true })).toBeDisabled();
  control.release();
});

test("a late fork response keeps the conversation opened while waiting", async ({ page }) => {
  const { control, main } = await openConversation(page, { holdFork: true });
  await main.getByRole("button", { name: "Fork Session After This Turn", exact: true }).click();
  await expect.poll(control.pending).toBe(true);
  await page.getByRole("button", { name: "Open command palette", exact: true }).press("ControlOrMeta+n");
  await expect(main.getByRole("heading", { name: "New conversation", exact: true })).toBeVisible();
  control.release();
  await expect(page.getByRole("tree", { name: "Conversations", exact: true }).getByText("Source for side discussion (Fork)", { exact: true })).toBeVisible();
  await capture(page, "fork-late-navigation");
  await expect(main.getByRole("heading", { name: "New conversation", exact: true })).toBeVisible();
});


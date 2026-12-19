import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseJsonFrame } from "../helpers/transport-frames.ts";
import { expect, test, waitForWorkbench, type Locator, type Page } from "./fixtures.ts";

async function openWelcome(page: Page, withoutModels = false) {
  if (withoutModels) {
    await page.routeWebSocket((url) => url.pathname === "/api/transport/ws", (socket) => {
      const server = socket.connectToServer();
      socket.onMessage((raw) => {
        const frame = parseJsonFrame(raw);
        if (frame.type === "stream:open" && frame.route === "stream:state-sync:modelSelection.models") {
          socket.send(JSON.stringify({
            type: "stream:data",
            id: frame.id,
            data: JSON.stringify({ type: "snapshot", snapshot: { value: [] } }),
          }));
        } else {
          server.send(raw);
        }
      });
    });
  }
  await page.goto("/");
  await waitForWorkbench(page);
  await page.evaluate(async () => (await import("/tests/workbench-workspace.fixture.ts")).openWelcome());
  const panel = page.getByRole("tabpanel", { name: "Welcome", exact: true });
  await expect(panel.getByRole("heading", { name: "Welcome to Harness" })).toBeVisible();
  if (withoutModels) {
    await expect(panel.getByRole("button").first()).toHaveAccessibleName("Model providers");
  }
  return panel;
}

async function capture(panel: Locator, name: string) {
  const directory = process.env.HARNESS_WELCOME_SCREENSHOTS;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await panel.screenshot({ path: join(directory, `${name}.png`), animations: "disabled" });
}

test("Welcome disables workspace and conversation actions until a model provider is configured", async ({ page }) => {
  const welcome = await openWelcome(page, true);
  await capture(welcome, "provider-required");
  const startButtons = welcome.locator(".welcome-start-action");
  await expect(startButtons).toHaveCount(3);
  await expect(startButtons.nth(0)).toHaveAccessibleName("Model providers");
  await expect(startButtons.nth(0)).toBeEnabled();
  await expect(welcome.getByRole("button", { name: "Create workspace", exact: true })).toBeDisabled();
  await expect(welcome.getByRole("button", { name: "New conversation", exact: true })).toBeDisabled();
  await startButtons.nth(0).click();
  await expect(page.getByRole("heading", { name: "Model Providers", exact: true })).toBeVisible();
});

test("Welcome enables workspace and conversation actions once a model provider is configured", async ({ page }) => {
  const welcome = await openWelcome(page);
  const startButtons = welcome.locator(".welcome-start-action");
  await expect(startButtons).toHaveCount(3);
  await expect(startButtons.nth(0)).toHaveAccessibleName("Create workspace");
  await expect(startButtons.nth(1)).toHaveAccessibleName("New conversation");
  await expect(startButtons.nth(2)).toHaveAccessibleName("Model providers");
  await expect(startButtons.nth(0)).toBeEnabled();
  await expect(startButtons.nth(1)).toBeEnabled();
  await startButtons.nth(0).click();
  await expect(page.getByRole("dialog", { name: "Create Workspace", exact: true })).toBeVisible();
});

test.describe("Welcome with multiple workspaces", () => {
  test.use({ viewport: { width: 850, height: 820 } });

  async function addWorkspaces(page: Page, count: number) {
    return page.evaluate(async ({ path, count }) => {
      const { createFileWorkspace } = await import("/tests/workbench-workspace.fixture.ts");
      return Array.from({ length: count }, () => createFileWorkspace(path));
    }, { path: tmpdir(), count });
  }

  async function removeWorkspaces(page: Page, entries: Awaited<ReturnType<typeof addWorkspaces>>) {
    await page.evaluate(async (entries) => {
      const { removeFileWorkspace } = await import("/tests/workbench-workspace.fixture.ts");
      for (const entry of entries.reverse()) removeFileWorkspace(entry);
    }, entries);
  }

  test("all workspaces can be reached from the Welcome workspace list", async ({ page }) => {
    const welcome = await openWelcome(page);
    const entries = await addWorkspaces(page, 6);
    try {
      const rows = welcome.locator(".welcome-recent-list > li");
      await expect(rows).not.toHaveCount(0);
      await capture(welcome, "workspace-list");
      await expect(rows.getByRole("button", { name: "New conversation in New workspace" })).toHaveCount(6);
    } finally {
      await removeWorkspaces(page, entries);
    }
  });

  test("the active workspace is identified in the Welcome workspace list", async ({ page }) => {
    const welcome = await openWelcome(page);
    const entries = await addWorkspaces(page, 2);
    try {
      await capture(welcome, "current-workspace");
      const activeRow = welcome.locator(".welcome-recent-item.is-active");
      await expect(activeRow.locator(".welcome-recent-open")).toHaveAttribute("aria-current", "true");
      await expect(activeRow.locator(".welcome-recent-name")).toHaveCSS("font-weight", "600");
    } finally {
      await removeWorkspaces(page, entries);
    }
  });
});

import { createServer } from "node:http";
import { mkdirSync } from "node:fs";
import { parseJsonFrame } from "../helpers/transport-frames.ts";
import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";

test.use({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });

async function capture(page: Page, name: string) {
  const dir = process.env.HARNESS_UX_SCREENSHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}.png`, animations: "disabled" });
}

test("model picker empty state shows Configure link that opens Model Providers settings", async ({ page }) => {
  await page.routeWebSocket((url) => url.pathname === "/api/transport/ws", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((raw) => {
      const frame = parseJsonFrame(raw);
      if (frame.type === "stream:open" && frame.route?.endsWith("state-sync:modelSelection.models")) {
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

  await page.goto("/");
  await waitForWorkbench(page);
  await page.evaluate(async () => (await import("/tests/workbench-workspace.fixture.ts")).launchSession({ prompt: "" }));
  await expect(page.getByRole("textbox", { name: "Message Harness" })).toBeVisible();

  await page.getByRole("button", { name: "Select model", exact: true }).click();
  const empty = page.locator(".model-picker-empty");
  await expect(empty).toContainText("No models available.");
  const configure = empty.getByRole("button", { name: "Configure", exact: true });
  await expect(configure).toBeVisible();
  await capture(page, "model-picker-empty-after");

  await configure.click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings).toBeVisible();
  await expect(settings.getByRole("heading", { name: "Model Providers", level: 3 })).toBeVisible();
});

test("provider editor normalizes bare domains, formats Zod errors, reuses saved API key, allows type change, and aligns Clear saved key inline", async ({ page }) => {
  const requests: Array<{ url?: string; authorization?: string }> = [];
  const endpoint = createServer((request, response) => {
    requests.push({ url: request.url, authorization: request.headers.authorization });
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({
      object: "list",
      data: [{ id: "demo-model", name: "Demo Model" }],
    }));
  });
  await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));

  try {
    const address = endpoint.address();
    if (!address || typeof address === "string") throw new Error("Mock catalog server failed to start");
    const origin = `http://127.0.0.1:${address.port}`;

    await page.goto("/");
    await waitForWorkbench(page);
    await page.getByRole("button", { name: "Open command palette", exact: true }).click();
    await page.getByText("Manage Model Providers", { exact: true }).click();

    const settings = page.getByRole("dialog", { name: "Settings" });
    const button = (name: string) => settings.getByRole("button", { name, exact: true });

    // 1. ZodError formatting (human-readable message, no raw JSON array)
    await button("Add Provider").click();
    await settings.getByRole("combobox", { name: "Provider type" }).click();
    await page.getByRole("option", { name: "OpenAI Chat Completions", exact: true }).click();
    await settings.getByLabel("API base URL", { exact: true }).fill("not a valid url");
    await button("Refresh models").click();
    const alert = settings.getByRole("alert");
    await expect(alert).toBeVisible();
    await expect(alert).toContainText("Enter an HTTP or HTTPS URL");
    await expect(alert).not.toContainText('"code"');
    await expect(alert).not.toContainText("[{");

    // 2. Bare domain normalization to https://
    await settings.getByLabel("API base URL", { exact: true }).fill("api.example.com/v1");
    await settings.getByLabel("API key", { exact: true }).fill("sk-demo-key");
    await button("Add Provider").click();

    const exampleItem = settings.getByRole("listitem").filter({ hasText: "Example" });
    await expect(exampleItem).toBeVisible();
    await exampleItem.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(settings.getByLabel("API base URL", { exact: true })).toHaveValue("https://api.example.com/v1");

    // 3. Inline "Clear saved key" aligned with "API key" label
    const apiKeyLabel = settings.locator(".key-header label", { hasText: "API key" });
    const clearButton = button("Clear saved key");
    await expect(apiKeyLabel).toBeVisible();
    await expect(clearButton).toBeVisible();
    const labelBox = await apiKeyLabel.boundingBox();
    const clearBox = await clearButton.boundingBox();
    expect(labelBox).not.toBeNull();
    expect(clearBox).not.toBeNull();
    expect(Math.abs(labelBox!.y - clearBox!.y)).toBeLessThan(12);

    // 4. Provider type is selectable in edit mode
    const typeSelect = settings.getByRole("combobox", { name: "Provider type" });
    await expect(typeSelect).toBeVisible();
    await capture(page, "provider-editor-after");

    await typeSelect.click();
    await page.getByRole("option", { name: "DeepSeek", exact: true }).click();
    await button("Save Changes").click();
    await expect(exampleItem).toContainText("DeepSeek");

    // Clean up Example provider
    await exampleItem.getByRole("button", { name: "Edit", exact: true }).click();
    await button("Delete Provider").click();
    await button("Confirm Delete").click();
    await expect(exampleItem).toHaveCount(0);

    // 5. Saved API key is reused when discovering models in edit mode
    await button("Add Provider").click();
    await settings.getByRole("combobox", { name: "Provider type" }).click();
    await page.getByRole("option", { name: "OpenAI Chat Completions", exact: true }).click();
    await settings.getByLabel("API base URL", { exact: true }).fill(`${origin}/v1`);
    await settings.getByLabel("API key", { exact: true }).fill("sk-saved-key");
    await expect(settings.getByText("Demo Model")).toBeVisible();
    await button("Add Provider").click();

    const localItem = settings.getByRole("listitem").filter({ hasText: `127.0.0.1:${address.port}` });
    await expect(localItem).toBeVisible();
    requests.length = 0;

    await localItem.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(settings.getByLabel("API key", { exact: true })).toHaveValue("");
    await button("Refresh models").click();
    await expect.poll(() => requests.length).toBeGreaterThan(0);
    expect(requests.at(-1)?.authorization).toBe("Bearer sk-saved-key");

    // Clean up local mock provider
    await button("Delete Provider").click();
    await button("Confirm Delete").click();
    await expect(localItem).toHaveCount(0);
  } finally {
    endpoint.closeAllConnections();
    await new Promise<void>((resolve) => endpoint.close(() => resolve()));
  }
});

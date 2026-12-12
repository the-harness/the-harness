import { createServer } from "node:http";
import { expect, test } from "./fixtures.ts";

test("imports an OpenAI catalog through the provider editor and reuses the saved key", async ({ page, context }) => {
  const requests: Array<{ url?: string; authorization?: string }> = [];
  const endpoint = createServer((request, response) => {
    requests.push({ url: request.url, authorization: request.headers.authorization });
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({
      object: "list",
      data: [{
        id: "vendor/model-data",
        name: "Catalog Fixture",
        context_window: 128_000,
        max_output_tokens: 8192,
        input_modalities: ["text", "image"],
      }],
    }));
  });
  await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));

  const chat = await context.newPage();
  try {
    const address = endpoint.address();
    if (!address || typeof address === "string") throw new Error("The catalog did not start.");
    const origin = `http://127.0.0.1:${address.port}`;
    const providerName = new URL(origin).host;
    await chat.goto("/");
    await chat.getByRole("button", { name: "Open command palette", exact: true }).press("ControlOrMeta+n");
    await chat.getByRole("button", { name: "Select model", exact: true }).click();
    const model = chat.getByRole("treeitem", { name: "Catalog Fixture", exact: true });

    await page.goto("/");
    await page.getByRole("button", { name: "Open command palette", exact: true }).click();
    await page.getByText("Manage Model Providers", { exact: true }).click();

    const editor = page.getByRole("region", { name: "Model providers" });
    const button = (name: string) => editor.getByRole("button", { name, exact: true });
    await button("Add Provider").click();
    await button("Refresh models").click();
    await expect(editor.getByRole("alert")).toContainText("Enter an HTTP or HTTPS URL");
    await editor.getByRole("combobox", { name: "Protocol" }).click();
    await page.getByRole("option", { name: "OpenAI Completions" }).click();
    await editor.getByText("Advanced", { exact: true }).click();
    await editor.getByLabel("API base URL", { exact: true }).fill(`${origin}/v1`);
    await editor.getByLabel(/Catalog URL/).fill(`${origin}/catalog/models?client=fixture`);
    await editor.getByLabel("Auto-load model catalog").uncheck();
    await editor.getByLabel("API key", { exact: true }).fill("sk-fixture");
    const listed = editor.getByRole("checkbox", { name: /Catalog Fixture/ });
    await listed.check();
    await button("Add Provider").click();

    const provider = editor.getByRole("button", { name: new RegExp(`^${providerName} `) });
    await expect(provider).toContainText("1 model");
    await expect(model).toBeVisible();
    await provider.click();
    await expect(editor.getByLabel("API key", { exact: true })).toHaveValue("");
    await button("Refresh models").click();
    await expect(listed).toBeChecked();
    expect(requests).toEqual([
      { url: "/catalog/models?client=fixture", authorization: "Bearer sk-fixture" },
      { url: "/catalog/models?client=fixture", authorization: "Bearer sk-fixture" },
    ]);
    const imported = editor.getByRole("listitem").filter({
      has: page.getByRole("button", { name: "Remove Catalog Fixture" }),
    });
    await expect(imported.getByText("vendor/model-data", { exact: true })).toBeVisible();
    await expect(imported.getByTitle("Context window: 128,000 tokens")).toBeVisible();

    await button("Delete Provider").click();
    await button("Confirm Delete").click();
    await expect(provider).toHaveCount(0);
    await expect(model).toHaveCount(0);
  } finally {
    await chat.close();
    endpoint.closeAllConnections();
    await new Promise<void>((resolve) => endpoint.close(() => resolve()));
  }
});

test("automatically publishes an enabled endpoint catalog without manual model imports", async ({ page, context }) => {
  let authorization: string | undefined;
  const endpoint = createServer((request, response) => {
    authorization = request.headers.authorization;
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({
      data: [{ id: "vendor/automatic", name: "Automatic Catalog Fixture" }],
    }));
  });
  await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));

  const chat = await context.newPage();
  const mirror = await context.newPage();
  try {
    const address = endpoint.address();
    if (!address || typeof address === "string") throw new Error("The catalog did not start.");
    const providerName = `127.0.0.1:${address.port}`;
    await chat.goto("/");
    await chat.getByRole("button", { name: "Open command palette", exact: true }).press("ControlOrMeta+n");
    await chat.getByRole("button", { name: "Select model", exact: true }).click();

    await mirror.goto("/");
    await mirror.getByRole("button", { name: "Open command palette", exact: true }).click();
    await mirror.getByText("Manage Model Providers", { exact: true }).click();
    const mirrorEditor = mirror.getByRole("region", { name: "Model providers" });
    await expect(mirrorEditor.getByRole("button", { name: "Add Provider", exact: true })).toBeEnabled();

    await page.goto("/");
    await page.getByRole("button", { name: "Open command palette", exact: true }).click();
    await page.getByText("Manage Model Providers", { exact: true }).click();
    const editor = page.getByRole("region", { name: "Model providers" });
    const button = (name: string) => editor.getByRole("button", { name, exact: true });
    await button("Add Provider").click();
    await editor.getByRole("combobox", { name: "Protocol" }).click();
    await page.getByRole("option", { name: "OpenAI Completions" }).click();
    await editor.getByText("Advanced", { exact: true }).click();
    await editor.getByLabel("API base URL", { exact: true }).fill(`http://127.0.0.1:${address.port}/v1`);
    await editor.getByLabel("API key", { exact: true }).fill("sk-fixture");
    await expect(editor.getByLabel("Auto-load model catalog")).toBeChecked();
    await button("Add Provider").click();

    const provider = editor.getByRole("button", { name: new RegExp(`^${providerName} `) });
    await expect(provider).toContainText("1 model");
    const mirrorProvider = mirrorEditor.getByRole("button", { name: new RegExp(`^${providerName} `) });
    await expect(mirrorProvider).toBeVisible();
    const model = chat.getByRole("treeitem", { name: "Automatic Catalog Fixture", exact: true });
    await expect(model).toBeVisible();
    expect(authorization).toBe("Bearer sk-fixture");

    await provider.click();
    const renamed = `Renamed ${providerName}`;
    await editor.getByText("Advanced", { exact: true }).click();
    await editor.getByLabel("Display name", { exact: true }).fill(renamed);
    await button("Save Changes").click();
    const mirrorRenamed = mirrorEditor.getByRole("button", { name: new RegExp(`^${renamed} `) });
    await expect(mirrorRenamed).toBeVisible();
    await editor.getByRole("button", { name: new RegExp(`^${renamed} `) }).click();
    await button("Delete Provider").click();
    await button("Confirm Delete").click();
    await expect(model).toHaveCount(0);
    await expect(mirrorRenamed).toHaveCount(0);
  } finally {
    await chat.close();
    await mirror.close();
    endpoint.closeAllConnections();
    await new Promise<void>((resolve) => endpoint.close(() => resolve()));
  }
});

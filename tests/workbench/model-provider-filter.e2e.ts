import { createServer } from "node:http";
import { expect, test } from "./fixtures.ts";

test("keeps manual catalog filters available when no models match", async ({ page }) => {
  const endpoint = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({
      data: Array.from({ length: 10 }, (_, index) => ({ id: `filter-model-${index}` })),
    }));
  });
  await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
  try {
    const address = endpoint.address();
    if (!address || typeof address === "string") throw new Error("The catalog did not start.");
    await page.goto("/");
    await page.getByRole("button", { name: "Open command palette", exact: true }).click();
    await page.getByText("Manage Model Providers", { exact: true }).click();
    const editor = page.getByRole("region", { name: "Model providers" });
    await editor.getByRole("button", { name: "Add Provider", exact: true }).click();
    await editor.getByRole("combobox", { name: "Protocol" }).click();
    await page.getByRole("option", { name: "OpenAI Completions" }).click();
    await editor.getByLabel("API base URL", { exact: true }).fill(`http://127.0.0.1:${address.port}/v1`);
    await editor.getByLabel("API key", { exact: true }).fill("sk-fixture");
    const search = editor.getByRole("searchbox", { name: "Search models" });
    await expect(search).toBeVisible();
    await search.fill("missing-model");
    await expect(editor.getByRole("status")).toHaveText("No models match “missing-model”.");
    await search.clear();
    await editor.getByText("Advanced", { exact: true }).click();
    await editor.getByLabel("Auto-load model catalog").uncheck();
    await expect(editor.getByRole("checkbox", { name: /^filter-model-0 / })).toBeVisible();
    await search.fill("missing-model");
    await expect(search).toBeVisible();
    await expect(search).toBeFocused();
    await expect(editor.getByRole("status")).toHaveText("No models match “missing-model”.");
    await search.clear();
    await expect(editor.getByRole("checkbox", { name: /^filter-model-0 / })).toBeVisible();
    await expect(editor.getByRole("checkbox")).toHaveCount(11);
  } finally {
    endpoint.closeAllConnections();
    await new Promise<void>((resolve) => endpoint.close(() => resolve()));
  }
});

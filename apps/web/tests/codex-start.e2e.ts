import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, waitForWorkbench } from "../../../tests/workbench/fixtures.ts";

test("Codex sends its first message and keeps one role prompt when reopening the conversation", async ({ page }) => {
  const requests: Array<{ messages: unknown[] }> = [];
  const endpoint = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    requests.push(JSON.parse(body));
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const content = requests.length === 1 ? "Codex startup reply" : "Codex continued reply";
    const choice = { index: 0, delta: { content }, finish_reason: "stop" };
    response.end(`data: ${JSON.stringify({ choices: [choice] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
  let provider: { id: string; revision: string } | undefined;
  try {
    await page.goto("/");
    await waitForWorkbench(page);
    provider = await page.evaluate(async (baseUrl) =>
      (await import("/tests/codex-start.fixture.ts")).installProvider(baseUrl),
      `http://127.0.0.1:${(endpoint.address() as AddressInfo).port}/v1`,
    );
    await page.getByRole("button", { name: "Open command palette", exact: true }).press("ControlOrMeta+n");
    const presets = page.getByRole("button", { name: "Select agent preset", exact: true });
    await expect(presets).not.toContainText("No preset");
    await presets.click();
    await page.getByRole("menuitemradio", { name: "Codex", exact: true }).click();
    await page.getByRole("button", { name: "Select model", exact: true }).click();
    await page.getByRole("treeitem", { name: "Codex startup replay", exact: true }).click();
    const composer = page.getByRole("textbox", { name: "Message Harness", exact: true });
    const firstInput = "Hello Codex initialization probe";
    await composer.fill(firstInput);
    await composer.press("Enter");
    await expect(page.getByText("Codex startup reply", { exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "Queued messages", exact: true })).toHaveCount(0);
    await expect(page.getByRole("alert").filter({ hasText: "Context is not initialized" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Stop response", exact: true })).toHaveCount(0);
    const firstRequest = JSON.stringify(requests[0]!.messages);
    expect(firstRequest.match(/<multi_agent_role>/g)).toHaveLength(1);
    expect(firstRequest.match(/<multi_agent_mode>/g)).toHaveLength(1);
    expect(firstRequest.indexOf("<multi_agent_role>")).toBeLessThan(firstRequest.indexOf(firstInput));
    expect(firstRequest.indexOf("<multi_agent_mode>")).toBeLessThan(firstRequest.indexOf(firstInput));

    await page.reload();
    await waitForWorkbench(page);
    await expect(page.getByText("Codex startup reply", { exact: true })).toBeVisible();
    await composer.fill("Continue the same conversation");
    await composer.press("Enter");
    await expect(page.getByText("Codex continued reply", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Stop response", exact: true })).toHaveCount(0);
    const continuedRequest = JSON.stringify(requests[1]!.messages);
    expect(continuedRequest.match(/<multi_agent_role>/g)).toHaveLength(1);
    expect(continuedRequest.match(/<multi_agent_mode>/g)).toHaveLength(1);
  } finally {
    endpoint.closeAllConnections();
    await new Promise<void>((resolve) => endpoint.close(() => resolve()));
    if (provider) await page.evaluate(async (record) =>
      (await import("/tests/codex-start.fixture.ts")).removeProvider(record), provider,
    );
  }
});

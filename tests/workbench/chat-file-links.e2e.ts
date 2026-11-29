import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

function toolCall(id: string, name: string, path: string) {
  return { $variants: ["core:llm:tool-call"], id, name, arguments: JSON.stringify({ path }) };
}

function toolResult(id: string, name: string, text: string) {
  return {
    $variants: ["core:llm:tool"],
    id: `${id}-result`,
    toolCallId: id,
    toolName: name,
    content: [{ $variants: ["core:llm:text"], text }],
  };
}

test("file links in chat tool calls open the file in an editor tab", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("frontend");
  const other = testInfo.outputPath("release");
  await mkdir(join(root, "src"), { recursive: true });
  await mkdir(other, { recursive: true });
  await writeFile(join(root, "src", "linked-read.ts"), "export const read = 1;\n");
  await writeFile(join(root, "linked-absolute.ts"), "export const absolute = 2;\n");

  await page.routeWebSocket(
    (url) => url.pathname === "/api/transport/ws",
    (socket) => {
      const server = socket.connectToServer();
      socket.onMessage((raw) => {
        const frame = JSON.parse(raw.toString());
        if (frame.type !== "request" || frame.path !== "/rpc/chat.loadMessages") {
          server.send(raw);
          return;
        }
        socket.send(
          JSON.stringify({
            type: "response",
            id: frame.id,
            ok: true,
            result: {
              messages: [
                {
                  $variants: ["core:llm:user"],
                  id: "links-prompt",
                  content: [{ $variants: ["core:llm:text"], text: "Read the files" }],
                },
                {
                  $variants: ["core:llm:assistant"],
                  id: "links-tools",
                  provider: "fixture",
                  model: "fixture",
                  content: [
                    toolCall("links-read", "read", "src/linked-read.ts"),
                    toolCall("links-absolute", "read", join(root, "linked-absolute.ts")),
                  ],
                },
                toolResult("links-read", "read", "export const read = 1;"),
                toolResult("links-absolute", "read", "export const absolute = 2;"),
              ],
            },
          }),
        );
      });
    },
  );

  await page.goto("/");
  await expect(page.getByRole("tab", { name: "Files", exact: true })).toBeVisible();
  const setup = await page.evaluate(
    async (roots) =>
      (await import("/tests/workbench-workspace.fixture.ts")).createWorkspaces(roots),
    [root, other] as const,
  );

  try {
    const chat = page.getByRole("region", { name: "Conversation", exact: true });
    const group = chat.locator(".activity-run > .ar-head");
    await expect(group).toBeVisible();
    if ((await group.getAttribute("aria-expanded")) !== "true") await group.click();

    await chat.getByRole("button", { name: "linked-read.ts", exact: true }).first().click();
    await expect(page.getByRole("tab", { name: /^linked-read\.ts\b/ })).toBeVisible();
    await expect(page.locator(".monaco-editor").getByText("export const read = 1;")).toBeVisible();

    await page.getByRole("tab", { name: "Chat", exact: true }).click();
    await chat.getByRole("button", { name: "linked-absolute.ts", exact: true }).first().click();
    await expect(page.getByRole("tab", { name: /^linked-absolute\.ts\b/ })).toBeVisible();
    await expect(
      page.locator(".monaco-editor").getByText("export const absolute = 2;"),
    ).toBeVisible();
  } finally {
    await page.evaluate(async (ids) => {
      (await import("/tests/workbench-workspace.fixture.ts")).removeWorkspaces(ids);
    }, setup);
  }
});

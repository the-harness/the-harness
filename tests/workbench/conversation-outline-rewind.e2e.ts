import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, waitForWorkbench } from "./fixtures.ts";

interface CapturedMessage {
  role?: string;
  content?: string | Array<{ type?: string; text?: string }>;
}

function extractMessageText(message: CapturedMessage): string {
  if (typeof message.content === "string") return message.content;
  if (!Array.isArray(message.content)) return "";
  return message.content
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("");
}

test("conversation outline drops rewound turns and renumbers subsequent turns", async ({ page }) => {
  await page.goto("/");
  await waitForWorkbench(page);

  const endpoint = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      let requestMessages: CapturedMessage[] = [];
      try {
        const parsed = JSON.parse(body) as { messages?: CapturedMessage[] };
        requestMessages = Array.isArray(parsed.messages) ? parsed.messages : [];
      } catch {
        requestMessages = [];
      }
      const lastUser = [...requestMessages].reverse().find((item) => item.role === "user");
      const reply = `Reply to: ${lastUser ? extractMessageText(lastUser) : "empty"}`;
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      const choice = { index: 0, delta: { content: reply }, finish_reason: "stop" };
      response.end(`data: ${JSON.stringify({ choices: [choice] })}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
  const { port } = endpoint.address() as AddressInfo;

  let provider: { id: string; revision: string } | undefined;
  try {
    provider = await page.evaluate(
      async (url) => (await import("/tests/sidechat.fixture.ts")).installProvider(url),
      `http://127.0.0.1:${port}/v1`,
    );
    await page.getByRole("button", { name: "Open command palette", exact: true }).press("ControlOrMeta+n");
    const main = page.locator(".chat-panel:not([data-chat-tab-id])");
    const composer = main.getByRole("textbox", { name: "Message Harness", exact: true });
    const messages = main.getByRole("region", { name: "Messages" });
    await expect(main.getByRole("heading", { name: "New conversation", exact: true })).toBeVisible();

    const modelPicker = main.getByRole("button", { name: "Select model", exact: true });
    await modelPicker.click();
    await page.getByRole("treeitem", { name: "Side chat fixture", exact: true }).click();
    await expect(modelPicker).toContainText("Side chat fixture");
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const { appScope } = await import("/tests/app-scope.ts");
          const { UiSessionManagerService } = await import("@harness/session-manager/ui");
          const { UiSessionDigestService } = await import("@harness/session-digest/ui");
          const { sessionModelIdField } = await import("@harness/model-selection/types");
          const sessions = appScope().get(UiSessionManagerService);
          const digests = appScope().get(UiSessionDigestService);
          const active = sessions.sessions.value.find((item) => item.id === sessions.activeId.value);
          return active ? (digests.get(active.id).get(sessionModelIdField) ?? null) : null;
        }),
      )
      .toContain("sidechat-fixture");

    await composer.fill("First prompt");
    await composer.press("Enter");
    await expect(messages.getByText("Reply to: First prompt", { exact: true })).toBeVisible();

    await composer.fill("Second prompt");
    await composer.press("Enter");
    await expect(messages.getByText("Reply to: Second prompt", { exact: true })).toBeVisible();

    // Reload so the non-draft session mounts with rewind actions and loads outline history from the server
    await page.reload();
    await waitForWorkbench(page);
    await expect(messages.getByText("Reply to: Second prompt", { exact: true })).toBeVisible();

    // Open the Outline panel and verify both turns are listed
    await page.evaluate(async () => {
      const { appScope } = await import("/tests/app-scope.ts");
      const { UiSecondarySidebarService } = await import("@harness/ui-secondary-sidebar");
      appScope().get(UiSecondarySidebarService).open("outline");
    });
    const outline = page.getByRole("region", { name: "Conversation outline", exact: true });
    await expect(outline).toBeVisible();
    await expect(outline.locator(".outline-item")).toHaveCount(2);
    await expect(outline.locator(".outline-item").nth(0)).toContainText("First prompt");
    await expect(outline.locator(".outline-item").nth(0)).toContainText("#1");
    await expect(outline.locator(".outline-item").nth(1)).toContainText("Second prompt");
    await expect(outline.locator(".outline-item").nth(1)).toContainText("#2");

    // Rewind the second turn: outline drops the rewound turn immediately
    const secondUserRow = messages.locator(".chat-row.user").nth(1);
    await secondUserRow.hover();
    await secondUserRow.getByRole("button", { name: "Edit & rewind", exact: true }).click();
    await expect(messages.getByText("Second prompt", { exact: true })).toBeHidden();
    await expect(outline.locator(".outline-item")).toHaveCount(1);
    await expect(outline.locator(".outline-item").nth(0)).toContainText("First prompt");
    await expect(outline.locator(".outline-item").nth(0)).toContainText("#1");

    // Resend an edited second turn: outline numbers it #2 without ghost turns
    await composer.fill("Second prompt edited");
    await composer.press("Enter");
    await expect(messages.getByText("Reply to: Second prompt edited", { exact: true })).toBeVisible();
    await expect(outline.locator(".outline-item")).toHaveCount(2);
    await expect(outline.locator(".outline-item").nth(1)).toContainText("Second prompt edited");
    await expect(outline.locator(".outline-item").nth(1)).toContainText("#2");

    // Hide the outline panel, rewind the second turn, and reopen to confirm no stale turn remains
    await page.evaluate(async () => {
      const { appScope } = await import("/tests/app-scope.ts");
      const { UiSecondarySidebarService } = await import("@harness/ui-secondary-sidebar");
      appScope().get(UiSecondarySidebarService).hide();
    });
    await expect(outline).toBeHidden();
    await secondUserRow.hover();
    await secondUserRow.getByRole("button", { name: "Edit & rewind", exact: true }).click();
    await expect(messages.getByText("Second prompt edited", { exact: true })).toBeHidden();
    await page.evaluate(async () => {
      const { appScope } = await import("/tests/app-scope.ts");
      const { UiSecondarySidebarService } = await import("@harness/ui-secondary-sidebar");
      appScope().get(UiSecondarySidebarService).open("outline");
    });
    await expect(outline).toBeVisible();
    await expect(outline.locator(".outline-item")).toHaveCount(1);
    await expect(outline.locator(".outline-item").nth(0)).toContainText("First prompt");
    await expect(outline.locator(".outline-item").nth(0)).toContainText("#1");

    // Rewind the first turn: clear the restored draft so rewind executes without a confirmation prompt
    await composer.fill("");
    const firstUserRow = messages.locator(".chat-row.user").first();
    await firstUserRow.hover();
    await firstUserRow.getByRole("button", { name: "Edit & rewind", exact: true }).click();
    await expect(messages.locator(".chat-row")).toHaveCount(0);
    await expect(outline.locator(".outline-item")).toHaveCount(0);
    await expect(outline.getByText("No turns in this conversation yet.", { exact: true })).toBeVisible();
  } finally {
    endpoint.closeAllConnections();
    await new Promise<void>((resolve) => endpoint.close(() => resolve()));
    if (provider) {
      await page.evaluate(
        async (record) => (await import("/tests/sidechat.fixture.ts")).removeProvider(record),
        provider,
      );
    }
  }
});

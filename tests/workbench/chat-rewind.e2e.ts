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

test("edit & rewind button, draft confirmation, and context menu rewind conversation in the UI", async ({
  page,
}) => {
  await page.goto("/");
  await waitForWorkbench(page);

  const seenRequests: CapturedMessage[][] = [];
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
      seenRequests.push(requestMessages);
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

    // Rewind becomes available as soon as the draft session leaves draft state, without reloading.
    const firstPromptRow = messages.locator(".chat-row.user").first();
    await firstPromptRow.hover();
    await expect(firstPromptRow.getByRole("button", { name: "Edit & rewind", exact: true })).toBeVisible();

    await composer.fill("Second prompt");
    await composer.press("Enter");
    await expect(messages.getByText("Reply to: Second prompt", { exact: true })).toBeVisible();

    // 1. Hover second user turn and click "Edit & rewind"
    const secondUserRow = messages.locator(".chat-row.user").nth(1);
    await secondUserRow.hover();
    await secondUserRow.getByRole("button", { name: "Edit & rewind", exact: true }).click();

    await expect(messages.getByText("Second prompt", { exact: true })).toBeHidden();
    await expect(messages.getByText("Reply to: Second prompt", { exact: true })).toBeHidden();
    await expect(messages.getByText("First prompt", { exact: true })).toBeVisible();
    await expect(messages.getByText("Reply to: First prompt", { exact: true })).toBeVisible();
    await expect(composer).toHaveValue("Second prompt");

    // 2. Edit the restored prompt and resend
    await composer.fill("Second prompt edited");
    await composer.press("Enter");
    await expect(messages.getByText("Second prompt edited", { exact: true })).toBeVisible();
    await expect(messages.getByText("Reply to: Second prompt edited", { exact: true })).toBeVisible();

    const thirdRequestTexts = (seenRequests.at(-1) ?? []).map(extractMessageText);
    expect(thirdRequestTexts).toContain("First prompt");
    expect(thirdRequestTexts).toContain("Second prompt edited");
    expect(thirdRequestTexts).not.toContain("Second prompt");
    expect(thirdRequestTexts).not.toContain("Reply to: Second prompt");

    // 3. Non-empty draft triggers confirmation dialog; dismiss cancels rewind
    await composer.fill("Unsent draft");
    const firstUserRow = messages.locator(".chat-row.user").first();
    page.once("dialog", async (dialog) => {
      expect(dialog.message()).toBe("Replace the current draft with this prompt?");
      await dialog.dismiss();
    });
    await firstUserRow.hover();
    await firstUserRow.getByRole("button", { name: "Edit & rewind", exact: true }).click();

    await expect(composer).toHaveValue("Unsent draft");
    await expect(messages.getByText("First prompt", { exact: true })).toBeVisible();
    await expect(messages.getByText("Reply to: Second prompt edited", { exact: true })).toBeVisible();

    // 4. Accept confirmation dialog rewinds to Turn 0 and restores First prompt
    page.once("dialog", async (dialog) => {
      expect(dialog.message()).toBe("Replace the current draft with this prompt?");
      await dialog.accept();
    });
    await firstUserRow.hover();
    await firstUserRow.getByRole("button", { name: "Edit & rewind", exact: true }).click();

    await expect(messages.locator(".chat-row")).toHaveCount(0);
    await expect(composer).toHaveValue("First prompt");

    // 5. Right-click context menu "Edit & Rewind" rewinds and populates composer
    await composer.fill("Context menu prompt");
    await composer.press("Enter");
    await expect(messages.getByText("Reply to: Context menu prompt", { exact: true })).toBeVisible();

    await messages.getByText("Context menu prompt", { exact: true }).click({ button: "right" });
    const menu = page.getByRole("menu", { name: "Message actions", exact: true });
    await menu.getByRole("menuitem", { name: "Edit & Rewind", exact: true }).click();

    await expect(messages.locator(".chat-row")).toHaveCount(0);
    await expect(composer).toHaveValue("Context menu prompt");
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

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseJsonFrame, stringifyJsonFrame } from "../helpers/transport-frames.ts";
import { expect, test, waitForWorkbench } from "./fixtures.ts";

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
  await mkdir(join(other, "src"), { recursive: true });
  await writeFile(join(other, "src", "linked-read.ts"), "export const other = true;\n");
  await writeFile(join(root, "src", "linked-read.ts"), "export const read = 1;\n");
  await writeFile(join(root, "linked-absolute.ts"), "export const absolute = 2;\n");

  await page.routeWebSocket(
    (url) => url.pathname === "/api/transport/ws",
    (socket) => {
      const server = socket.connectToServer();
      socket.onMessage((raw) => {
        const frame = parseJsonFrame(raw);
        const route: string = frame.path ?? frame.route ?? "";
        if (frame.type === "stream:open" && route.endsWith("chatTranscript.subscribe")) {
          // The page mock is the whole truth here; keep the committed tail silent.
          return;
        }
        if (frame.type !== "request" || !route.endsWith("chatTranscript.loadMessages")) {
          server.send(raw);
          return;
        }
        const messages = [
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
        ];
        socket.send(
          stringifyJsonFrame({
            type: "response",
            id: frame.id,
            ok: true,
            result: {
              revision: 0,
              startIndex: 0,
              entries: messages.map((message, index) => ({ index, message })),
              nextBefore: null,
              hasMore: false,
            },
          }),
        );
      });
    },
  );

  await page.goto("/");
  await expect(page.getByRole("region", { name: "Conversations", exact: true })).toBeVisible();
  await waitForWorkbench(page);
  const setup = await page.evaluate(
    async (roots) => {
      const fixture = await import("/tests/workbench-workspace.fixture.ts");
      const setup = fixture.createWorkspaces(roots);
      await fixture.persistActiveSession();
      return setup;
    },
    [root, other] as const,
  );

  let backgroundId: string | undefined;
  try {
    await page.evaluate(async (id) => {
      (await import("/tests/workbench-workspace.fixture.ts")).renameSession(id, "Frontend discussion");
    }, setup.session);
    const frontend = page.getByRole("treeitem", { name: /^Frontend discussion/ });
    await frontend.click();
    const chat = page.getByRole("region", { name: "Conversation", exact: true });
    await expect(chat.getByRole("heading", { name: "Frontend discussion", exact: true })).toBeVisible();
    const group = chat.locator(".activity-run > .ar-head");
    await expect(group).toBeVisible();
    if ((await group.getAttribute("aria-expanded")) !== "true") await group.click();

    backgroundId = await page.evaluate(
      async (workspaceId) =>
        (await import("/tests/workbench-workspace.fixture.ts")).launchSession({
          prompt: "",
          workspaceId,
          focus: false,
        }),
      setup.release,
    );
    await page.evaluate(async (workspaceId) => {
      (await import("/tests/workbench-workspace.fixture.ts")).activateWorkspace(workspaceId);
    }, setup.release);
    await expect.poll(() =>
      page.evaluate(async () => (await import("/tests/app-workspace.fixture.ts")).activeRoots()),
    ).toEqual([other]);
    await chat.getByRole("button", { name: "linked-read.ts", exact: true }).first().press("Enter");
    await expect(page.getByRole("tab", { name: /^linked-read\.ts\b/ })).toBeVisible();
    await expect(page.locator(".monaco-editor").getByText("export const read = 1;")).toBeVisible();

    await page.getByRole("tab", { name: "Frontend discussion", exact: true }).click();
    await chat.getByRole("button", { name: "linked-absolute.ts", exact: true }).first().click();
    await expect(page.getByRole("tab", { name: /^linked-absolute\.ts\b/ })).toBeVisible();
    await expect(
      page.locator(".monaco-editor").getByText("export const absolute = 2;"),
    ).toBeVisible();
  } finally {
    await page.evaluate(async ({ setup, backgroundId }) => {
      const fixture = await import("/tests/workbench-workspace.fixture.ts");
      if (backgroundId) fixture.removeSessions([backgroundId]);
      fixture.removeWorkspaces(setup);
    }, { setup, backgroundId });
  }
});

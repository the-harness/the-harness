import { parseJsonFrame, stringifyJsonFrame } from "../helpers/transport-frames.ts";
import { expect, test, waitForWorkbench } from "./fixtures.ts";

test("opening a normal workbench conversation follows long restored history to the bottom", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 430, height: 720 });
  await page.routeWebSocket((url) => url.pathname === "/api/transport/ws", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((raw) => {
      const frame = parseJsonFrame(raw);
      const route: string = frame.path ?? frame.route ?? "";
      if (frame.type === "stream:open" && route.endsWith("chatTranscript.subscribe")) {
        // The page mock is the whole truth here; keep the committed tail silent.
      } else if (frame.type === "request" && route.endsWith("chatTranscript.loadMessages")) {
        socket.send(stringifyJsonFrame({ type: "response", id: frame.id, ok: true, result: {
          revision: 0,
          startIndex: 0,
          entries: [
            { index: 0, message: { $variants: ["core:llm:user"], id: "prompt", content: [{ $variants: ["core:llm:text"], text: "Inspect the tool output." }] } },
            { index: 1, message: { $variants: ["core:llm:assistant"], id: "response", provider: "fixture", model: "fixture", content: [{ $variants: ["core:llm:text"], text: Array.from({ length: 35 }, (_, i) => `Result line ${i + 1}`).join("\n\n") }] } },
          ], nextBefore: null, hasMore: false,
        } }));
      } else server.send(raw);
    });
  });
  await page.goto("/");
  await waitForWorkbench(page);
  await page.getByRole("button", { name: "Open command palette", exact: true }).press("ControlOrMeta+n");
  const chat = page.getByRole("region", { name: "Conversation", exact: true });
  const transcript = chat.getByRole("region", { name: "Messages", exact: true });
  await expect(chat.getByText("Result line 35", { exact: true })).toHaveCount(1);
  await expect(chat.locator(".markdown p").filter({ hasText: /^Result line 35$/ })).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath("normal-entry-initial.png"), animations: "disabled" });
  const metrics = await transcript.evaluate((el) => ({ top: el.scrollTop, height: el.clientHeight, total: el.scrollHeight }));
  console.log(JSON.stringify(metrics));
  await expect.poll(() => transcript.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(1);
});

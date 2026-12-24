import crypto from "node:crypto";
import http from "node:http";
import { BrowserSessionManager } from "../../packages/browser/src/index.ts";
import { BrowserAxService } from "../../packages/browser-ax/src/index.ts";
import { BrowserCdpService } from "../../packages/browser-cdp/src/index.ts";
import { useBrowserTools } from "../../packages/browser-tools/src/setups.ts";
import { createDescriptor, inject, Scope, useServices } from "../../packages/di/src/index.ts";
import { ToolCallBlock, type ToolCallId } from "../../packages/llm/src/index.ts";
import { ToolCallService } from "../../packages/tool-call/src/index.ts";
import { describe, expect, it } from "vite-plus/test";

describe("browser-cdp backend runtime E2E", () => {
  it("drives a real Chromium page via CdpBrowserSessionProvider, BrowserAxService, useBrowserTools, and screencast frames", async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html>
<html>
<head><meta charset="utf-8"><title>CDP Counter</title></head>
<body>
  <button id="inc" onclick="this.dataset.count = String((Number(this.dataset.count || 0) + 1)); this.textContent = 'Count: ' + this.dataset.count;">Count: 0</button>
  <input id="box" placeholder="Type here" />
</body>
</html>`);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const url = `http://127.0.0.1:${port}/`;

    const scope = Scope.createRoot();
    try {
      scope.provide(createDescriptor(BrowserSessionManager));
      scope.provide(createDescriptor(BrowserCdpService));
      scope.provide(ToolCallService);
      scope.setup(() => {
        const manager = inject(BrowserSessionManager);
        const cdp = inject(BrowserCdpService);
        manager.useOpener((id) => cdp.ensureSession(id));
        manager.hooks.setup.use((_, next) => {
          useServices([BrowserAxService]);
          next();
        });
        useBrowserTools();
      });
      await scope.ready();

      const tools = scope.get(ToolCallService);
      const cdpService = scope.get(BrowserCdpService);

      const [nav] = await tools.execute([
        ToolCallBlock.create({
          id: crypto.randomUUID() as ToolCallId,
          name: "browser_navigate",
          arguments: JSON.stringify({ url }),
        }),
      ]);
      expect(nav!.isError).toBe(false);
      const navJson = JSON.parse((nav!.content[0] as { text: string }).text) as {
        tabId: string;
        title: string;
      };
      expect(navJson.title).toBe("CDP Counter");

      const [axObs] = await tools.execute([
        ToolCallBlock.create({
          id: crypto.randomUUID() as ToolCallId,
          name: "browser_observe",
          arguments: JSON.stringify({ tabId: navJson.tabId, mode: "ax" }),
        }),
      ]);
      expect(axObs!.isError).toBe(false);
      const axText = (axObs!.content[0] as { text: string }).text;
      expect(axText).toContain('button "Count: 0"');
      const btnMatch = /\[(e\d+)\]\s+button\s+"Count: 0"/.exec(axText);
      expect(btnMatch).toBeTruthy();

      const [shotObs] = await tools.execute([
        ToolCallBlock.create({
          id: crypto.randomUUID() as ToolCallId,
          name: "browser_observe",
          arguments: JSON.stringify({ tabId: navJson.tabId, mode: "screenshot" }),
        }),
      ]);
      expect(shotObs!.isError).toBe(false);
      expect(JSON.stringify(shotObs!.content)).toContain("image/jpeg");

      const [actRes] = await tools.execute([
        ToolCallBlock.create({
          id: crypto.randomUUID() as ToolCallId,
          name: "browser_act",
          arguments: JSON.stringify({ tabId: navJson.tabId, ref: btnMatch![1]!, action: "click" }),
        }),
      ]);
      expect(actRes!.isError).toBe(false);

      const [evalRes] = await tools.execute([
        ToolCallBlock.create({
          id: crypto.randomUUID() as ToolCallId,
          name: "browser_eval",
          arguments: JSON.stringify({
            tabId: navJson.tabId,
            code: "document.getElementById('inc').textContent",
          }),
        }),
      ]);
      expect(evalRes!.isError).toBe(false);
      expect((evalRes!.content[0] as { text: string }).text).toContain("Count: 1");

      // Verify screencast frame streaming + input dispatch on the backend session
      const session = cdpService.getSession(navJson.tabId)!;
      const ac = new AbortController();
      let receivedFrame = false;
      for await (const frame of session.subscribeFrames(ac.signal)) {
        expect(frame.sessionId).toBe(navJson.tabId);
        expect(frame.data.length).toBeGreaterThan(100);
        receivedFrame = true;
        ac.abort();
        break;
      }
      expect(receivedFrame).toBe(true);
    } finally {
      scope.dispose();
      server.close();
    }
  }, 30_000);
});

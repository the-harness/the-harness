import type { Page } from "@playwright/test";
import { parseJsonFrame, stringifyJsonFrame } from "./transport-frames.ts";

export async function openWithEmptySessionCatalog(page: Page): Promise<void> {
  const emptyCatalog = Promise.withResolvers<void>();
  await page.routeWebSocket(
    (url) => url.pathname === "/api/transport/ws",
    (socket) => {
      const server = socket.connectToServer();
      let sessionStreamId: string | undefined;
      socket.onMessage((raw) => {
        const frame = parseJsonFrame(raw);
        if (frame.type === "stream:open" && frame.route === "stream:state-sync:sessions.items") {
          sessionStreamId = frame.id;
        }
        server.send(raw);
      });
      server.onMessage((raw) => {
        const frame = parseJsonFrame(raw);
        if (
          frame.type === "stream:data" &&
          frame.id === sessionStreamId &&
          frame.data.type === "snapshot"
        ) {
          frame.data.snapshot.items = [];
          socket.send(stringifyJsonFrame(frame));
          emptyCatalog.resolve();
        } else {
          socket.send(raw);
        }
      });
    },
  );

  await page.goto("/");
  await emptyCatalog.promise;
}

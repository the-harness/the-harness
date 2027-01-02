import type { WebSocketRoute } from "@playwright/test";
import { stringifyJsonFrame } from "./transport-frames.ts";

export function extensionSnapshots(read: () => readonly unknown[], held = false) {
  // The workbench and each workspace subscribe to the same extension state.
  const subscribers: (() => void)[] = [];
  return {
    subscribe(socket: WebSocketRoute, id: string) {
      const send = () => socket.send(stringifyJsonFrame({
        type: "stream:data", id, data: { type: "snapshot", snapshot: { value: read() } },
      }));
      subscribers.push(send);
      if (!held) send();
    },
    ready: () => subscribers.length > 0,
    publish() {
      held = false;
      for (const send of subscribers) send();
    },
  };
}

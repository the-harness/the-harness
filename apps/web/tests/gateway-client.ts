import { parseJsonFrame, stringifyJsonFrame } from "../../../tests/helpers/transport-frames.ts";
import { randomUUID } from "node:crypto";
import { on, once } from "node:events";
import { WebSocket } from "ws";

export async function openTestGateway(origin: string, headers: Record<string, string>) {
  const socket = new WebSocket(origin.replace(/^http/, "ws") + "/api/transport/ws", { headers });
  await once(socket, "open", { signal: AbortSignal.timeout(10_000) });

  async function call<T = unknown>(path: string, body?: unknown): Promise<T> {
    const id = randomUUID();
    const frames = on(socket, "message", {
      close: ["close"],
      signal: AbortSignal.timeout(10_000),
    });
    socket.send(stringifyJsonFrame({ type: "request", id, path: "/rpc/" + path, body }));
    for await (const [raw] of frames) {
      const frame = parseJsonFrame(raw) as {
        id?: string;
        type?: string;
        ok?: boolean;
        error?: string;
        result: T;
      };
      if (frame.type !== "response" || frame.id !== id) continue;
      if (!frame.ok) throw new Error(frame.error ?? path);
      return frame.result;
    }
    throw new Error("Gateway closed while waiting for " + path);
  }

  return { socket, call, close: () => socket.terminate() };
}

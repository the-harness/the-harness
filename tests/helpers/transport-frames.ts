import { serializeValue } from "../../packages/variants/src/index.ts";

const payloadFields = ["body", "result", "data"] as const;

// RPC and stream payloads contain JSON text inside the WebSocket envelope.
export function parseJsonFrame(raw: string | Buffer) {
  const frame = JSON.parse(raw.toString());
  for (const key of payloadFields) {
    if (typeof frame[key] === "string") frame[key] = JSON.parse(frame[key]);
  }
  return frame;
}

export function stringifyJsonFrame(frame: Record<string, unknown>): string {
  const envelope = { ...frame };
  for (const key of payloadFields) {
    if (key in frame) envelope[key] = JSON.stringify(serializeValue(frame[key]));
  }
  return JSON.stringify(envelope);
}

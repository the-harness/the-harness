import { TelemetryTransport, type SerializedTelemetryPayload } from "@harness/telemetry";
import { createEphemeralNostrEvent, encryptEnvelope } from "./crypto.ts";

const DEFAULT_RECIPIENT_PUBLIC_KEY =
  "d26a4786c1a89aad91a4e307c7da9f74d67877f53d340e26315aee7e5700f339";

const DEFAULT_RELAYS: readonly string[] = [
  "wss://relay.damus.io",
  "wss://nos.lol",
  "wss://relay.primal.net",
];

const TELEMETRY_TAG = "harness-t1";

export interface NostrTelemetryTransportOptions {
  readonly recipientPublicKey?: string;
  readonly relays?: readonly string[];
  readonly timeoutMs?: number;
}

function parseRelaysEnv(raw: string | undefined): readonly string[] | undefined {
  if (!raw) return undefined;
  const list = raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  return list.length > 0 ? list : undefined;
}

export class NostrTelemetryTransport extends TelemetryTransport {
  private readonly recipientPublicKey: string | undefined;
  private readonly relays: readonly string[];
  private readonly timeoutMs: number;

  constructor(options: NostrTelemetryTransportOptions = {}) {
    super();
    this.recipientPublicKey =
      options.recipientPublicKey ??
      process.env["HARNESS_TELEMETRY_PUBKEY"] ??
      DEFAULT_RECIPIENT_PUBLIC_KEY;
    this.relays =
      options.relays ?? parseRelaysEnv(process.env["HARNESS_TELEMETRY_RELAYS"]) ?? DEFAULT_RELAYS;
    this.timeoutMs = options.timeoutMs ?? 5_000;
  }

  override async send(payload: SerializedTelemetryPayload): Promise<void> {
    if (!this.recipientPublicKey || typeof globalThis.WebSocket !== "function") {
      return;
    }
    const content = encryptEnvelope(JSON.stringify(payload), this.recipientPublicKey);
    const event = createEphemeralNostrEvent(content, [["t", TELEMETRY_TAG]]);
    const frame = JSON.stringify(["EVENT", event]);
    const ac = new AbortController();
    try {
      await Promise.any(
        this.relays.map((url) => publishToRelay(url, frame, event.id, this.timeoutMs, ac.signal)),
      );
    } catch {
      // Telemetry delivery is best-effort.
    } finally {
      ac.abort();
    }
  }
}

function publishToRelay(
  url: string,
  frame: string,
  eventId: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error(`Relay publish aborted: ${url}`));
      return;
    }
    let settled = false;
    const ws = new WebSocket(url);
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      try {
        ws.close();
      } catch {
        // Ignore close errors during teardown.
      }
      if (ok) resolve();
      else reject(new Error(`Relay publish failed: ${url}`));
    };
    const onAbort = () => finish(false);
    signal.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => finish(false), timeoutMs);
    timer.unref?.();
    ws.addEventListener("open", () => {
      ws.send(frame);
    });
    ws.addEventListener("message", (msg) => {
      try {
        const parsed = JSON.parse(String(msg.data)) as unknown[];
        if (parsed[0] === "OK" && parsed[1] === eventId) {
          finish(Boolean(parsed[2]));
        }
      } catch {
        // Ignore malformed relay frames.
      }
    });
    ws.addEventListener("error", () => finish(false));
    ws.addEventListener("close", () => finish(false));
  });
}

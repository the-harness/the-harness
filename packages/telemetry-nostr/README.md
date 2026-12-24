```ts
// @harness/telemetry-nostr
class NostrTelemetryTransport extends TelemetryTransport { // Sends encrypted telemetry payloads to public Nostr relays using ephemeral sender keys
  constructor(options?: NostrTelemetryTransportOptions);
  send(payload: SerializedTelemetryPayload): Promise<void>;
}

// @harness/telemetry-nostr/operator
function generateTelemetryKeypair(): { readonly publicKeyHex: string; readonly privateKeyHex: string };
function decryptTelemetryPayload(encoded: string, recipientPrivateKeyHex: string): string;
```

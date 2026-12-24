```ts
// @harness/telemetry
const TelemetryEnabledField: FieldKey<Config, boolean>; // User preference toggle (defaults to true)

abstract class TelemetryPayload extends ExtensibleVariants {} // Extensible variants: subclasses define telemetry event payloads

class LaunchTelemetryPayload extends TelemetryPayload {
  readonly entry: string;
  readonly commit: string;
  readonly os: NodeJS.Platform;
  readonly osVersion: string;
  readonly arch: NodeJS.Architecture;
  readonly locale: string;
}

type SerializedTelemetryPayload = SerializedVariant & { readonly instanceId: string };

abstract class TelemetryTransport { // Extensible interface: custom DI transports implement this token
  abstract send(payload: SerializedTelemetryPayload): Promise<void>;
}

class TelemetryService {
  readonly instanceId: string;
  readonly enabled: ComputedRef<boolean>;
  report(payload: TelemetryPayload): Promise<void>;
}

// @harness/telemetry/workbench
const useTelemetrySettings: () => void; // Register Privacy & Telemetry toggle in UiSettingsService
```

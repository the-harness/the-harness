import { Config } from "@harness/config/configuration";
import { ExtensibleVariants, type SerializedVariant, variant } from "@harness/variants";
import { z } from "zod";

export const TelemetryEnabledField = Config.defineField(
  "harness:telemetry:enabled",
  z.boolean().default(true),
);

// Extensible variants: subclasses define telemetry event payloads.
@variant("core:telemetry:payload")
export abstract class TelemetryPayload extends ExtensibleVariants {}

@variant("core:telemetry:launch")
export class LaunchTelemetryPayload extends TelemetryPayload {
  declare readonly entry: string;
  declare readonly commit: string;
  declare readonly os: NodeJS.Platform;
  declare readonly osVersion: string;
  declare readonly arch: NodeJS.Architecture;
  declare readonly locale: string;
}

export type SerializedTelemetryPayload = SerializedVariant & {
  readonly instanceId: string;
};

// Extensible interface: custom DI transports implement this token to deliver serialized payloads.
export abstract class TelemetryTransport {
  abstract send(payload: SerializedTelemetryPayload): Promise<void>;
}

export interface TelemetryOptions {
  readonly isDev?: boolean;
}

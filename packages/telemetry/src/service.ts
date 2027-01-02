import { createHash } from "node:crypto";
import { ConfigStoreService } from "@harness/config";
import { inject, optionalInject } from "@harness/di";
import { HarnessIdentityService } from "@harness/harness-identity";
import { ExtensibleVariants } from "@harness/variants";
import { computed, type ComputedRef } from "reactivity";
import {
  TelemetryEnabledField,
  TelemetryTransport,
  type TelemetryOptions,
  type TelemetryPayload,
} from "./types.ts";

const INSTANCE_SALT = ":harness:telemetry:v1";
const TRUTHY_ENV = new Set(["1", "true", "on", "yes", "enabled"]);

function isTruthyEnv(value: string | undefined): boolean {
  return value !== undefined && TRUTHY_ENV.has(value.trim().toLowerCase());
}

export class TelemetryService {
  private readonly identity = inject(HarnessIdentityService);
  private readonly configStore = optionalInject(ConfigStoreService);
  private readonly transport = optionalInject(TelemetryTransport);

  readonly enabled: ComputedRef<boolean> = computed(() => {
    if (isTruthyEnv(process.env["DO_NOT_TRACK"])) return false;
    if (isTruthyEnv(process.env["HARNESS_TELEMETRY_DISABLED"])) return false;
    if (isTruthyEnv(process.env["CI"]) || this.options.isDev) return false;

    const configured = this.configStore?.bucket("user").get(TelemetryEnabledField.name);
    if (configured === false) return false;

    return true;
  });

  constructor(private readonly options: TelemetryOptions = {}) {
  }

  get instanceId(): string {
    return createHash("sha256")
      .update(`${this.identity.id}${INSTANCE_SALT}`, "utf8")
      .digest("hex")
      .slice(0, 32);
  }

  async report(payload: TelemetryPayload): Promise<void> {
    if (!this.enabled.value || !this.transport) return;
    try {
      await this.transport.send({
        ...ExtensibleVariants.serialize(payload),
        instanceId: this.instanceId,
      });
    } catch {
      // Telemetry must never interrupt normal application flow.
    }
  }
}

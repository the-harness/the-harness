import { AccessAuthority } from "@harness/access";
import { inject, type Descriptor } from "@harness/di";
import type { TransportClient } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import type { SerializedVariant } from "@harness/variants";
import { computed, type ComputedRef } from "reactivity";
import { UiGatewayTransport } from "./ui/index.ts";

export class WebUiGatewayTransport extends UiGatewayTransport {
  private readonly connection = inject(WebTransportConnection);

  override readonly connected: ComputedRef<boolean> = computed(
    () => this.connection.status.value === "connected",
  );

  override readonly readyAuthority: ComputedRef<AccessAuthority | undefined> = computed(() => {
    const raw = this.connection.readyPayload.value?.authority;
    if (!raw || typeof raw !== "object") return undefined;
    try {
      return AccessAuthority.deserialize(raw as SerializedVariant);
    } catch {
      return undefined;
    }
  });

  override forHarness(harnessId: string): Descriptor<TransportClient> {
    return WebTransportClient.forHarness(harnessId);
  }
}

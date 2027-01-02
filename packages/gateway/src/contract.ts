import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { z } from "zod";

export const harnessConnectionStatus = z.enum(["idle", "connecting", "connected", "error"]);
export type HarnessConnectionStatus = z.infer<typeof harnessConnectionStatus>;

const harnessCatalog = z
  .object({
    defaultHarnessId: z.string().optional(),
    items: z
      .array(
        z
          .object({
            harnessId: z.string(),
            name: z.string(),
            kind: z.string(),
            location: z.string().optional(),
            status: harnessConnectionStatus.optional(),
            error: z.string().optional(),
          })
          .readonly(),
      )
      .readonly(),
  })
  .readonly();

export type HarnessCatalog = z.infer<typeof harnessCatalog>;

export const GatewayStateSyncContract = defineStateSyncContract("gateway", {
  catalog: stateSync.value(harnessCatalog),
});

export const GatewayRpcContract = defineRpcContract("gateway", {
  connectHarness: rpc.call(z.object({ harnessId: z.string() }), z.void()),
});

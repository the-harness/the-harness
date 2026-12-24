import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { z } from "zod";
import {
  AccessTokenIdSchema,
  AccessTokenSummarySchema,
  CreateAccessTokenInputSchema,
  CreatedAccessTokenSchema,
} from "./types.ts";

export * from "./types.ts";

export const AccessTokensStateSyncContract = defineStateSyncContract("access-tokens", {
  items: stateSync.array(AccessTokenSummarySchema, { writable: false }),
});

export const AccessTokensRpcContract = defineRpcContract("access-tokens", {
  create: rpc.call(CreateAccessTokenInputSchema, CreatedAccessTokenSchema, {
    binaryInput: false as const,
    binaryOutput: false as const,
  }),
  revoke: rpc.call(z.object({ id: AccessTokenIdSchema }), z.boolean(), {
    binaryInput: false as const,
    binaryOutput: false as const,
  }),
});

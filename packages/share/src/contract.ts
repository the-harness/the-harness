import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { z } from "zod";
import {
  CreatedShareSchema,
  CreateShareInputSchema,
  ShareIdSchema,
  ShareRecordSchema,
  UpdateShareInputSchema,
} from "./types.ts";

export * from "./types.ts";

export const ShareStateSyncContract = defineStateSyncContract("share", {
  items: stateSync.array(ShareRecordSchema, { writable: false }),
});

export const ShareRpcContract = defineRpcContract("share", {
  create: rpc.call(CreateShareInputSchema, CreatedShareSchema, {
    binaryInput: false as const,
    binaryOutput: false as const,
  }),
  update: rpc.call(UpdateShareInputSchema, ShareRecordSchema.optional(), {
    binaryInput: false as const,
    binaryOutput: false as const,
  }),
  revoke: rpc.call(z.object({ id: ShareIdSchema }), z.boolean(), {
    binaryInput: false as const,
    binaryOutput: false as const,
  }),
});

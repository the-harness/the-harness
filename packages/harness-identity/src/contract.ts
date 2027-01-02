import { defineRpcContract, rpc } from "@harness/rpc";
import { z } from "zod";

export const HarnessIdentityRpcContract = defineRpcContract("harnessIdentity", {
  get: rpc.call(z.void(), z.object({ harnessId: z.string() })),
});

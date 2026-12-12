import { defineRpcContract, rpc } from "@harness/rpc";
import type { SerializedVariant } from "@harness/variants";
import { z } from "zod";

export const ComposerDraftRpcContract = defineRpcContract("composerDraft", {
  get: rpc.call(z.void(), z.custom<readonly SerializedVariant[]>()),
  set: rpc.call(
    z.object({
      blocks: z.array(z.custom<SerializedVariant>((v) => typeof v === "object" && v !== null)),
    }),
    z.void(),
  ),
});

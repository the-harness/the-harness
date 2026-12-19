import { ContentBlock } from "@harness/llm";
import { defineRpcContract, rpc } from "@harness/rpc";
import { z } from "zod";

export const ComposerDraftRpcContract = defineRpcContract("composerDraft", {
  get: rpc.call(z.void(), z.array(ContentBlock.schema())),
  set: rpc.call(
    z.object({
      blocks: z.array(ContentBlock.schema()),
    }),
    z.void(),
  ),
});

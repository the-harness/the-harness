import { defineRpcContract, rpc } from "@harness/rpc";
import { z } from "zod";

export const UploadedImageMeta = z.object({
  id: z.string(),
  mimeType: z.string(),
  filename: z.string().optional(),
  bytes: z.number(),
  width: z.number().optional(),
  height: z.number().optional(),
  originalWidth: z.number().optional(),
  originalHeight: z.number().optional(),
});
export type UploadedImageMeta = z.infer<typeof UploadedImageMeta>;

export const ImageRpcContract = defineRpcContract("images", {
  upload: rpc.call(
    z.object({
      data: z.instanceof(Uint8Array),
      mimeType: z.string(),
      filename: z.string().optional(),
    }),
    UploadedImageMeta,
  ),
  read: rpc.call(
    z.object({ id: z.string() }),
    z.object({ data: z.instanceof(Uint8Array), mimeType: z.string() }).nullable(),
  ),
});

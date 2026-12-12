import { defineSetup, inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { ImageRpcContract } from "./contract.ts";
import { ImageStorageService } from "./index.ts";

export const useImageHandlers = defineSetup(() => {
  const images = inject(ImageStorageService);
  inject(RpcServerService).useHandlers(ImageRpcContract, {
    upload: ({ data, mimeType, filename }) =>
      images.save(Buffer.from(data.buffer, data.byteOffset, data.byteLength), mimeType, filename),
    read: async ({ id }) => {
      const result = await images.read(id);
      return result ? { data: new Uint8Array(result.data), mimeType: result.mimeType } : null;
    },
  });
});

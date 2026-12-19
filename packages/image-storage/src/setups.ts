import { AgentLoop } from "@harness/agent-loop";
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

// Context keeps image references only; each request hydrates a copy with the stored bytes.
export const useImageStorageRequestHook = defineSetup(() => {
  const images = inject(ImageStorageService);
  inject(AgentLoop).hooks.prepareMessages.use(async (history, next) =>
    Promise.all((await next(history)).map((message) => images.hydrateMessage(message))),
  );
});

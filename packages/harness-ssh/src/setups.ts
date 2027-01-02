import { defineSetup, inject } from "@harness/di";
import type { HarnessRegistry } from "@harness/gateway";
import { RpcServerService } from "@harness/rpc";
import { StreamServerService } from "@harness/stream";
import { SshHarnessRpcContract, SshHarnessStreamContract } from "./contract.ts";
import { SshHarnessesService, type UseSshHarnessesOptions } from "./service.ts";
import { addSshConfigHost, listSshConfigHosts } from "./ssh-config.ts";

export const useSshHarnesses = defineSetup(
  (registry: HarnessRegistry, options?: UseSshHarnessesOptions) => {
    inject(SshHarnessesService).mount(registry, options);
  },
);

export const useSshHarnessStreamHandlers = defineSetup(() => {
  const service = inject(SshHarnessesService);
  inject(StreamServerService).useHandlers(SshHarnessStreamContract, {
    prompts: (_input: void, context: { signal?: AbortSignal }) =>
      service.streamPrompts(context.signal),
  });
});

export const useSshHarnessRpcHandlers = defineSetup(() => {
  const service = inject(SshHarnessesService);
  inject(RpcServerService).useHandlers(SshHarnessRpcContract, {
    add: (input: Parameters<SshHarnessesService["add"]>[0]) => service.add(input),
    remove: async ({ harnessId }: { harnessId: string }) => {
      service.remove(harnessId);
    },
    listConfigHosts: async () => [...(await listSshConfigHosts())],
    addConfigHost: async (entry: Parameters<typeof addSshConfigHost>[0]) => {
      await addSshConfigHost(entry);
    },
    respondPrompt: async ({ id, value }: { id: string; value?: string }) => {
      service.respondPrompt(id, value);
    },
  });
});

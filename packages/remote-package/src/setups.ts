import { defineSetup, inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { REMOTE_PACKAGE_HANDLERS, RemotePackageService } from "./service.ts";
import { RemotePackageRpc } from "./types.ts";

export const useRemotePackageHandlers = defineSetup(() => {
  const handlers = inject(RemotePackageService)[REMOTE_PACKAGE_HANDLERS]();
  const { fetchBundle, readFile, bundleRemote } = RemotePackageRpc.endpoints;
  inject(RpcServerService).useHandlers(RemotePackageRpc, {
    fetchBundle: (input) => {
      const parsed = fetchBundle.input.parse(input);
      return handlers.fetchBundle(parsed.id, parsed.externals, parsed.platform);
    },
    readFile: (input) => {
      const parsed = readFile.input.parse(input);
      return handlers.readFile(parsed.id, parsed.path);
    },
    bundleRemote: (input) => {
      const parsed = bundleRemote.input.parse(input);
      return handlers.bundleRemote(parsed.harnessId, parsed.id, parsed.externals, parsed.platform);
    },
  });
});

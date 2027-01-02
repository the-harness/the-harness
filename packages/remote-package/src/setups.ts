import { CurrentScope, defineSetup, inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { RootServerTransport, ServerTransport } from "@harness/transport";
import { REMOTE_PACKAGE_HANDLERS, RemotePackageService } from "./service.ts";
import { RemotePackageRpc } from "./types.ts";

const useReverseRemotePackageHandlers = defineSetup(() => {
  const handlers = inject(RemotePackageService)[REMOTE_PACKAGE_HANDLERS]();
  const { fetchBundle, readFile } = RemotePackageRpc.endpoints;
  inject(RpcServerService).useHandlers(RemotePackageRpc, {
    fetchBundle: (input) => {
      const parsed = fetchBundle.input.parse(input);
      return handlers.fetchBundle(parsed.id, parsed.externals, parsed.platform);
    },
    readFile: (input) => {
      const parsed = readFile.input.parse(input);
      return handlers.readFile(parsed.id, parsed.path);
    },
  });
});

export function createRemotePackageServerTransport(): RootServerTransport {
  const scope = inject(CurrentScope).createChild();
  try {
    scope.provideAll([
      [ServerTransport, RootServerTransport],
      RpcServerService,
    ]);
    scope.setup(() => {
      useReverseRemotePackageHandlers();
    });
    return scope.get(ServerTransport) as RootServerTransport;
  } catch (error) {
    scope.dispose();
    throw error;
  }
}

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

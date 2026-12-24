import { defineSetup, inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { BrowserAuthRpcContract } from "./contract.ts";
import { BrowserAuthService } from "./index.ts";

export const useBrowserAuthRpcHandlers = defineSetup(() => {
  const auth = inject(BrowserAuthService);
  inject(RpcServerService).useHandlers(BrowserAuthRpcContract, {
    listChromeProfiles: (input) => auth.listChromeProfiles(input?.baseDir),
    listChromeSites: ({ profileDir }) => auth.listChromeSites(profileDir),
    importFromChrome: (input) => auth.importFromChrome(input),
    listCredentials: (input) => auth.listCredentials(input?.origin),
    getCredential: ({ id, expectedOrigin }) => auth.getCredential(id, expectedOrigin),
    saveCredential: (input) => auth.saveCredential(input),
    deleteCredential: (input) => auth.deleteCredential(input?.id),
  });
});

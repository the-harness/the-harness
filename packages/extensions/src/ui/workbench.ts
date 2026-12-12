import { CurrentScope, defineSetup, inject } from "@harness/di";
import { RemotePackageClient } from "@harness/remote-package/client";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiExtensionClient } from "./index.ts";
import { mountWebExtensions } from "./web.ts";

export const useWebExtensions = defineSetup(() => {
  mountWebExtensions(
    inject(CurrentScope),
    inject(UiExtensionClient),
    inject(RemotePackageClient),
    inject(UiNotificationService),
  );
});

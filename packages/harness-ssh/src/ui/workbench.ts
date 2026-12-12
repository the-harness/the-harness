import { defineSetup, inject } from "@harness/di";
import { UiGatewayService } from "@harness/gateway/ui";
import { RpcClientService } from "@harness/rpc";
import { StreamClientService } from "@harness/stream";
import { UiQuickInputService } from "@harness/ui-quick-input";
import { UiSettingsService } from "@harness/ui-settings";
import { SshHarnessRpcContract } from "../contract.ts";
import { startSshPromptListener } from "./prompts.ts";
import SshHarnessesSection from "./SshHarnessesSection.vue";

export const useSshGatewayRemover = defineSetup(() => {
  const sshRpc = inject(RpcClientService).use(SshHarnessRpcContract);
  inject(UiGatewayService).useRemover("ssh", (harnessId) => sshRpc.remove({ harnessId }));
});

export const useSshPromptListener = defineSetup(() => {
  startSshPromptListener(
    inject(StreamClientService),
    inject(RpcClientService),
    inject(UiQuickInputService),
  );
});

export const useSshHarnessesSettingsSection = defineSetup(() => {
  inject(UiSettingsService).use({
    id: "harnesses",
    label: "Harnesses",
    display: "full",
    search: "section",
    scope: "global",
    component: SshHarnessesSection,
  });
});

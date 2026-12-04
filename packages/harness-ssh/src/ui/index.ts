import { inject } from "@harness/di";
import { UiGatewayService } from "@harness/gateway/ui";
import { RpcClientService } from "@harness/rpc";
import { StreamClientService } from "@harness/stream";
import { UiQuickInputService } from "@harness/ui-quick-input";
import { UiSettingsService } from "@harness/ui-settings";
import { onScopeDispose } from "reactivity";
import { SshHarnessRpcContract, SshHarnessStreamContract } from "../contract.ts";
import SshHarnessesSection from "./SshHarnessesSection.vue";

export function useSshHarnessWorkbench(): void {
  const gateway = inject(UiGatewayService);
  const sshRpc = inject(RpcClientService).use(SshHarnessRpcContract);
  const sshStream = inject(StreamClientService).use(SshHarnessStreamContract);
  const quickInput = inject(UiQuickInputService);

  gateway.useRemover("ssh", (harnessId) => sshRpc.remove({ harnessId }));

  const ac = new AbortController();
  onScopeDispose(() => ac.abort());
  void (async () => {
    try {
      for await (const req of sshStream.prompts(undefined, ac.signal)) {
        if (ac.signal.aborted) break;
        let value: string | undefined;
        if (req.kind === "host-key") {
          const choice = await quickInput.showQuickPick(
            [
              { label: "yes", description: "Trust host key and continue" },
              { label: "no", description: "Abort connection" },
            ],
            {
              title: `SSH Host Key (${req.host})`,
              placeHolder: req.prompt,
              ignoreFocusOut: true,
            },
          );
          value = choice?.label;
        } else {
          value = await quickInput.showInputBox({
            title: `SSH Authentication (${req.host})`,
            prompt: req.prompt,
            password: true,
          });
        }
        await sshRpc.respondPrompt({ id: req.id, value }).catch(() => {});
      }
    } catch {
      // Stream closed on scope dispose or disconnect.
    }
  })();

  inject(UiSettingsService).use({
    id: "harnesses",
    label: "Harnesses",
    display: "full",
    search: "section",
    scope: "global",
    component: SshHarnessesSection,
  });
}

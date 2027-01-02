import type { RpcClientService } from "@harness/rpc";
import type { StreamClientService } from "@harness/stream";
import type { UiQuickInputService } from "@harness/ui-quick-input";
import { onScopeDispose } from "reactivity";
import { SshHarnessRpcContract, SshHarnessStreamContract } from "../contract.ts";

export function startSshPromptListener(
  streamClient: StreamClientService,
  rpcClient: RpcClientService,
  quickInput: UiQuickInputService,
): void {
  const sshStream = streamClient.use(SshHarnessStreamContract);
  const sshRpc = rpcClient.use(SshHarnessRpcContract);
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
}

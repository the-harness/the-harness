import type { RpcClient } from "@harness/rpc";
import type { FilePickerBackend } from "@harness/ui-file-picker";
import type { UiNotificationService } from "@harness/ui-notifications";
import type { UiQuickInputService } from "@harness/ui-quick-input";
import type { ExecutorHostEntry, ExecutorHostRpcContract, RemoteExecutorId } from "../contract.ts";

export function createExecutorPickerBackend(
  executorHostRpc: RpcClient<typeof ExecutorHostRpcContract>,
  executorId: RemoteExecutorId,
): FilePickerBackend {
  return {
    list: (opts) => executorHostRpc.listDirectory({ executorId, ...opts }),
    createDirectory: async (parentPath, name) =>
      (await executorHostRpc.createDirectory({ executorId, parentPath, name })).path,
  };
}

export async function promptAndAddSshExecutor(
  quickInput: UiQuickInputService,
  executorHostRpc: RpcClient<typeof ExecutorHostRpcContract>,
  notifications?: UiNotificationService,
): Promise<ExecutorHostEntry | undefined> {
  const hostInput = await quickInput.showInputBox({
    title: "Add Remote Executor (SSH)",
    prompt: "Enter SSH target (e.g. user@10.0.0.1 or an alias in ~/.ssh/config)",
    placeHolder: "user@host",
    validateInput: (value) => (value.trim() ? undefined : "SSH host is required"),
  });
  if (!hostInput) return undefined;
  const host = hostInput.trim();

  const labelInput = await quickInput.showInputBox({
    title: "Add Remote Executor (SSH)",
    prompt: "Display name for this executor",
    value: host,
    placeHolder: host,
  });
  if (labelInput === undefined) return undefined;

  const portInput = await quickInput.showInputBox({
    title: "Add Remote Executor (SSH)",
    prompt: "SSH port (leave empty for default)",
    placeHolder: "22",
    validateInput: (value) => {
      const trimmed = value.trim();
      if (!trimmed) return undefined;
      const n = Number(trimmed);
      return Number.isInteger(n) && n > 0 && n <= 65535 ? undefined : "Invalid port number";
    },
  });
  if (portInput === undefined) return undefined;
  const port = portInput.trim() ? Number(portInput.trim()) : undefined;

  let entry: ExecutorHostEntry;
  try {
    entry = await executorHostRpc.addSsh({
      host,
      label: labelInput.trim() || host,
      port,
    });
  } catch (err) {
    notifications?.error(
      `Failed to add executor: ${err instanceof Error ? err.message : String(err)}`,
    );
    return undefined;
  }

  try {
    return await executorHostRpc.connect({ executorId: entry.id });
  } catch (err) {
    notifications?.error(
      `Saved ${entry.label}, but failed to connect: ${err instanceof Error ? err.message : String(err)}`,
    );
    return entry;
  }
}

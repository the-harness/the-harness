import type { UiGatewayService } from "@harness/gateway/ui";
import type { SshConfigHost, SshHarnessRpcContract } from "@harness/harness-ssh/contract";
import { RpcClientService, type RpcClient } from "@harness/rpc";
import type { UiFilePickerService } from "@harness/ui-file-picker";
import type { UiNotificationService } from "@harness/ui-notifications";
import type { QuickPickItem, UiQuickInputService } from "@harness/ui-quick-input";
import type { UiWorkbenchService } from "@harness/ui-workbench";
import type { UiWorkspaceService } from "@harness/ui-workspace";
import { openWorkspaceConfig } from "./workspaceActions.ts";

interface ParsedSshCommand {
  readonly hostName: string;
  readonly user?: string;
  readonly port?: number;
  readonly identityFile?: string;
}

interface HostPickItem extends QuickPickItem {
  readonly kind: "add" | "config" | "harness";
  readonly host?: string;
  readonly name?: string;
  readonly harnessId?: string;
}

function folderBasename(folder: string): string {
  const trimmed = folder.trim().replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return index >= 0 ? trimmed.slice(index + 1) || trimmed : trimmed;
}

function tokenizeCommand(input: string): string[] | undefined {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | undefined;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (quote) {
      if (ch === quote) quote = undefined;
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (quote) return undefined;
  if (current) tokens.push(current);
  return tokens;
}

function parseSshCommand(raw: string): ParsedSshCommand | undefined {
  const tokens = tokenizeCommand(raw.trim());
  if (!tokens?.length) return undefined;

  let index = tokens[0] === "ssh" ? 1 : 0;
  let user: string | undefined;
  let port: number | undefined;
  let identityFile: string | undefined;
  let target: string | undefined;

  while (index < tokens.length) {
    const token = tokens[index]!;
    if (token === "-p" || token === "-i" || token === "-l") {
      const value = tokens[++index];
      if (!value) return undefined;
      if (token === "-p") {
        const parsedPort = Number(value);
        if (!Number.isInteger(parsedPort) || parsedPort <= 0 || parsedPort > 65535) return undefined;
        port = parsedPort;
      } else if (token === "-i") {
        identityFile = value;
      } else {
        user = value;
      }
      index++;
      continue;
    }
    if (token.startsWith("-p") && token.length > 2) {
      const parsedPort = Number(token.slice(2));
      if (!Number.isInteger(parsedPort) || parsedPort <= 0 || parsedPort > 65535) return undefined;
      port = parsedPort;
      index++;
      continue;
    }
    if (token.startsWith("-i") && token.length > 2) {
      identityFile = token.slice(2);
      index++;
      continue;
    }
    if (token.startsWith("-l") && token.length > 2) {
      user = token.slice(2);
      index++;
      continue;
    }
    if (token.startsWith("-") || target) return undefined;
    target = token;
    index++;
  }

  if (!target) return undefined;
  const at = target.lastIndexOf("@");
  if (at > 0 && at < target.length - 1) {
    user = user ?? target.slice(0, at);
    return { hostName: target.slice(at + 1), user, port, identityFile };
  }
  if (at !== -1) return undefined;
  return { hostName: target, user, port, identityFile };
}

function formatConfigDescription(entry: SshConfigHost): string | undefined {
  const target = [entry.user ? `${entry.user}@` : "", entry.hostName ?? ""].join("");
  const withPort = target && entry.port ? `${target}:${entry.port}` : target;
  if (!withPort || withPort === entry.alias) return undefined;
  return withPort;
}

function buildHostItems(
  configHosts: readonly SshConfigHost[],
  gateway: UiGatewayService,
): { items: HostPickItem[]; configAliases: Set<string> } {
  const sshHarnesses = gateway.harnesses.value.filter((item) => item.kind === "ssh");
  const configAliases = new Set(configHosts.map((item) => item.alias));
  const items: HostPickItem[] = [
    ...configHosts.map((entry): HostPickItem => {
      const existing = sshHarnesses.find((item) => item.location === entry.alias);
      return {
        kind: "config",
        label: entry.alias,
        description: formatConfigDescription(entry),
        detail: existing?.status === "connected" ? "Connected · ~/.ssh/config" : "~/.ssh/config",
        host: entry.alias,
        name: existing?.name ?? entry.alias,
        harnessId: existing?.harnessId,
      };
    }),
    ...sshHarnesses
      .filter((item) => !item.location || !configAliases.has(item.location))
      .map((item): HostPickItem => ({
        kind: "harness",
        label: item.name,
        description: item.location && item.location !== item.name ? item.location : undefined,
        detail: item.status === "connected" ? "Connected" : "Saved SSH host",
        host: item.location ?? item.name,
        name: item.name,
        harnessId: item.harnessId,
      })),
    {
      kind: "add",
      label: "+ Add New SSH Host...",
      description: "Save a new host to ~/.ssh/config",
      alwaysShow: true,
    },
  ];
  return { items, configAliases };
}

async function promptNewSshHost(
  quickInput: UiQuickInputService,
  sshRpc: RpcClient<typeof SshHarnessRpcContract>,
  notifications: UiNotificationService,
  configAliases: Set<string>,
): Promise<{ host: string; name: string } | undefined> {
  const command = (
    await quickInput.showInputBox({
      title: "Add New SSH Host (1/2)",
      prompt: "Enter SSH connection command or host (e.g. ssh user@devbox -p 2222)",
      placeHolder: "ssh user@hostname",
      validateInput: (value) =>
        parseSshCommand(value) ? undefined : "Enter a valid SSH host or command (e.g. user@host)",
    })
  )?.trim();
  if (!command) return undefined;

  const parsed = parseSshCommand(command);
  if (!parsed) return undefined;

  let alias = parsed.hostName;
  let saveError: string | undefined;
  while (true) {
    const value = await quickInput.showInputBox({
      title: "Add New SSH Host (2/2)",
      prompt: saveError ?? "Host alias to save in ~/.ssh/config",
      value: alias,
      validateInput: (value) => {
        const trimmed = value.trim();
        if (!trimmed) return "Host alias is required";
        if (/\s|[*?]/.test(trimmed)) return "Host alias cannot contain spaces or wildcards";
        if (trimmed.startsWith("!") || /(^|\/)\./.test(trimmed)) {
          return "Host alias cannot start with ! or a dot path segment";
        }
        if (configAliases.has(trimmed)) return `Host '${trimmed}' already exists in ~/.ssh/config`;
        return undefined;
      },
    });
    if (!value?.trim()) return undefined;
    alias = value.trim();

    try {
      await sshRpc.addConfigHost({
        alias,
        hostName: parsed.hostName,
        user: parsed.user,
        port: parsed.port,
        identityFile: parsed.identityFile,
      });
      return { host: alias, name: alias };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      saveError = `Failed to save SSH host: ${message}`;
      notifications.error(saveError);
    }
  }
}

async function connectWithPersistentPicker(
  quickInput: UiQuickInputService,
  sshRpc: RpcClient<typeof SshHarnessRpcContract>,
  gateway: UiGatewayService,
  notifications: UiNotificationService,
): Promise<{ harnessId: string; targetName: string } | undefined> {
  let configHosts = await sshRpc.listConfigHosts().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    notifications.error(`Failed to read ~/.ssh/config: ${message}`);
    return [];
  });
  let { items, configAliases } = buildHostItems(configHosts, gateway);

  return await new Promise((resolve) => {
    let settled = false;
    let connecting = false;
    let transitioning = false;

    const finish = (result: { harnessId: string; targetName: string } | undefined) => {
      if (settled) return;
      settled = true;
      picker.dispose();
      resolve(result);
    };

    const connectTarget = async (
      targetHost: string,
      targetName: string,
      existingHarnessId?: string,
    ) => {
      connecting = true;
      configHosts = await sshRpc.listConfigHosts().catch(() => configHosts);
      if (settled) return;
      ({ items, configAliases } = buildHostItems(configHosts, gateway));
      const activeItem = items.find((item) => item.host === targetHost);
      picker.update({
        title: `Connecting to ${targetName}`,
        placeholder: `Establishing SSH connection to ${targetHost}...`,
        value: "",
        busy: true,
        enabled: false,
        ignoreFocusOut: true,
        items,
        activeItems: activeItem ? [activeItem] : undefined,
      });
      picker.show();

      try {
        let harnessId = existingHarnessId;
        if (!harnessId) {
          const existing = gateway.harnesses.value.find(
            (item) => item.kind === "ssh" && item.location === targetHost,
          );
          if (existing) {
            harnessId = existing.harnessId;
          } else {
            const added = await sshRpc.add({ name: targetName, host: targetHost });
            harnessId = added.harnessId;
          }
        }

        if (settled) return;
        const currentHarness = gateway.harnesses.value.find((item) => item.harnessId === harnessId);
        if (currentHarness?.status !== "connected") {
          await gateway.connect(harnessId);
        }

        finish({ harnessId, targetName });
      } catch (error) {
        if (settled) return;
        connecting = false;
        const message = error instanceof Error ? error.message : String(error);
        notifications.error(`Failed to connect to ${targetName}: ${message}`);
        configHosts = await sshRpc.listConfigHosts().catch(() => configHosts);
        if (settled) return;
        ({ items, configAliases } = buildHostItems(configHosts, gateway));
        picker.update({
          title: "Add Remote Workspace",
          placeholder: "Select an SSH host from ~/.ssh/config or add a new one",
          value: "",
          busy: false,
          enabled: true,
          items,
        });
        picker.show();
      }
    };

    const picker = quickInput.createPicker<HostPickItem>(
      {
        title: "Add Remote Workspace",
        placeholder: "Select an SSH host from ~/.ssh/config or add a new one",
        matchDescription: true,
        matchDetail: true,
        ignoreFocusOut: true,
        items,
      },
      {
        onAccept: () => {
          if (connecting) return;
          const picked = picker.state.activeItems[0] ?? picker.state.selectedItems[0];
          if (!picked) return;

          if (picked.kind === "add") {
            transitioning = true;
            picker.hide();
            void (async () => {
              const created = await promptNewSshHost(quickInput, sshRpc, notifications, configAliases);
              transitioning = false;
              if (!created) {
                finish(undefined);
                return;
              }
              await connectTarget(created.host, created.name);
            })();
            return;
          }

          if (!picked.host || !picked.name) return;
          void connectTarget(picked.host, picked.name, picked.harnessId);
        },
        onHide: () => {
          if (settled || transitioning) return;
          finish(undefined);
        },
      },
    );

    picker.show();
  });
}

export async function addRemoteWorkspaceFromInput(
  quickInput: UiQuickInputService,
  sshRpc: RpcClient<typeof SshHarnessRpcContract>,
  gateway: UiGatewayService,
  notifications: UiNotificationService,
  filePicker: UiFilePickerService,
  workspaces: UiWorkspaceService,
  workbench: UiWorkbenchService,
): Promise<void> {
  const connected = await connectWithPersistentPicker(quickInput, sshRpc, gateway, notifications);
  if (!connected) return;

  try {
    const remoteScope = gateway.scope(connected.harnessId);
    const folders = await filePicker.pickOpen({
      mode: "directory",
      multiple: true,
      title: `Add Remote Workspace (${connected.targetName})`,
      confirmLabel: "Add Workspace",
      rpc: remoteScope.get(RpcClientService),
    });
    if (!folders?.length) return;

    const workspace = await workspaces.createRemoteWorkspace(connected.harnessId, {
      name: folderBasename(folders[0]!),
      folders,
    });
    openWorkspaceConfig(workbench, workspaces, workspace);

    const summary = folders.length === 1 ? `'${folders[0]}'` : `${folders.length} folders`;
    notifications.info(`Connected remote workspace ${summary} on ${connected.targetName}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    notifications.error(`Failed to add remote workspace: ${message}`);
  }
}

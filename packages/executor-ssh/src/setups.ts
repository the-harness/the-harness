import { brand } from "@harness/brand";
import { defineSetup, inject, onServiceInit } from "@harness/di";
import {
  ExecutorHostRpcContract,
  ExecutorHostStateSyncContract,
  ExecutorManager,
  type ExecutorHostEntry,
  type ExecutorState,
  type RemoteExecutorId,
} from "@harness/executor-manager";
import { HarnessIdentityService } from "@harness/harness-identity";
import { createRemotePackageServerTransport } from "@harness/remote-package/setups";
import { type RpcContract, type RpcEndpoints, RpcServerService } from "@harness/rpc";
import { SqliteService } from "@harness/sqlite";
import { StateSyncServerService, SyncedArrayHost } from "@harness/state-sync";
import {
  NodeWorkspaceBrowseRpcContract,
  WORKSPACE_BROWSE_EXECUTOR_MODULE,
} from "@harness/workspace-fs";
import { stampFilePickerListing, stampFilePickerPath } from "@harness/workspace-fs/file-picker";
import { NodeFilePickerRpcContract } from "@harness/workspace-fs/file-picker-contract";
import { useFilePickerHandlers, useWorkspaceBrowseRpcHandlers } from "@harness/workspace-fs/setups";
import { watchEffect } from "reactivity";
import { createSshExecutor } from "./index.ts";
import { executorsTable } from "./schema.ts";
import { listSshConfigHosts } from "./ssh-config.ts";

interface ExecutorMeta {
  readonly label: string;
  readonly host: string;
  readonly port?: number;
  readonly user?: string;
  readonly identityFile?: string;
  readonly source: "configured" | "ssh-config";
}

function buildExecutorDetail(meta: ExecutorMeta): string | undefined {
  const target = meta.user && !meta.host.includes("@") ? `${meta.user}@${meta.host}` : meta.host;
  return meta.port ? `${target}:${meta.port}` : target;
}

function toExecutorSlug(value: string): string {
  return (
    value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "remote"
  );
}

/**
 * Registers SSH executor persistence, `~/.ssh/config` discovery, RPC/StateSync host handlers,
 * and remote workspace browse/file-picker forwarding in the current server scope.
 */
export const useSshExecutorHost = defineSetup(() => {
  const sqlite = inject(SqliteService);
  const executorManager = inject(ExecutorManager);
  const reverseServerTransport = createRemotePackageServerTransport();

  const metaMap = new Map<RemoteExecutorId, ExecutorMeta>();
  const registerSsh = (executorId: RemoteExecutorId, meta: ExecutorMeta) => {
    metaMap.set(executorId, meta);
    if (executorManager.executors.has(executorId)) return;
    const sshTarget =
      meta.user && !meta.host.includes("@") ? `${meta.user}@${meta.host}` : meta.host;
    executorManager.register(
      createSshExecutor({
        executorId,
        host: sshTarget,
        port: meta.port,
        identityFile: meta.identityFile,
        sshOptions: ["-o", "ClearAllForwardings=yes"],
        reverseServerTransport,
      }),
    );
  };

  const toEntry = (state: ExecutorState): ExecutorHostEntry => {
    const meta = metaMap.get(state.executorId);
    return {
      id: state.executorId,
      label: meta?.label ?? state.executorId,
      detail: meta ? buildExecutorDetail(meta) : undefined,
      host: meta?.host,
      port: meta?.port,
      user: meta?.user,
      identityFile: meta?.identityFile,
      source: meta?.source ?? "ssh-config",
      status: state.status,
      error: state.error,
    };
  };

  const executorsHost = new SyncedArrayHost<ExecutorHostEntry>([]);
  const syncExecutors = () => {
    const next = Array.from(executorManager.executors.values(), toEntry);
    executorsHost.items.splice(0, executorsHost.items.length, ...next);
  };

  watchEffect(syncExecutors, { flush: "sync" });
  inject(StateSyncServerService).useHandlers(ExecutorHostStateSyncContract, {
    executors: () => executorsHost,
  });

  let executorsReady: Promise<void> | undefined;
  const loadExecutors = async () => {
    await sqlite.ensureTable(executorsTable);
    const rows = await sqlite.read<{
      id: string;
      label: string;
      host: string;
      port: number | null;
      user: string | null;
      identity_file: string | null;
    }>("SELECT id, label, host, port, user, identity_file FROM executors");
    for (const row of rows) {
      registerSsh(brand<RemoteExecutorId>(row.id), {
        label: row.label,
        host: row.host,
        port: row.port ?? undefined,
        user: row.user ?? undefined,
        identityFile: row.identity_file ?? undefined,
        source: "configured",
      });
    }
    const configHosts = await listSshConfigHosts().catch(() => []);
    for (const host of configHosts) {
      const executorId = brand<RemoteExecutorId>(`ssh:${host.alias}`);
      if (metaMap.has(executorId)) continue;
      registerSsh(executorId, {
        label: host.alias,
        host: host.alias,
        port: host.port,
        user: host.user,
        identityFile: host.identityFile,
        source: "ssh-config",
      });
    }
    syncExecutors();
  };
  onServiceInit(() => (executorsReady ??= loadExecutors()));

  const identity = inject(HarnessIdentityService);
  const getRemoteClient = async <T extends RpcEndpoints>(
    executorId: string,
    contract: RpcContract<T>,
  ) => {
    await executorsReady;
    return await executorManager.getRpcClient(
      brand<RemoteExecutorId>(executorId),
      contract,
      WORKSPACE_BROWSE_EXECUTOR_MODULE,
    );
  };
  const getRemoteFilePickerClient = (executorId: string) =>
    getRemoteClient(executorId, NodeFilePickerRpcContract);

  useWorkspaceBrowseRpcHandlers({
    getRemoteClient: (executorId) => getRemoteClient(executorId, NodeWorkspaceBrowseRpcContract),
  });
  useFilePickerHandlers({
    getRemoteClient: getRemoteFilePickerClient,
  });

  inject(RpcServerService).useHandlers(ExecutorHostRpcContract, {
    list: async () => {
      await executorsReady;
      return Array.from(executorManager.executors.values(), toEntry);
    },
    addSsh: async (input) => {
      await executorsReady;
      const host = input.host.trim();
      const label = input.label?.trim() || host;
      const user = input.user?.trim() || undefined;
      const identityFile = input.identityFile?.trim() || undefined;
      const baseId = `ssh:${toExecutorSlug(label)}`;
      let executorId = brand<RemoteExecutorId>(baseId);
      let suffix = 2;
      while (executorManager.executors.has(executorId)) {
        executorId = brand<RemoteExecutorId>(`${baseId}-${suffix++}`);
      }
      sqlite.write(
        "INSERT INTO executors (id, label, host, port, user, identity_file) VALUES (?, ?, ?, ?, ?, ?)",
        executorId,
        label,
        host,
        input.port ?? null,
        user ?? null,
        identityFile ?? null,
      );
      registerSsh(executorId, {
        label,
        host,
        port: input.port,
        user,
        identityFile,
        source: "configured",
      });
      syncExecutors();
      return toEntry(executorManager.executors.get(executorId)!);
    },
    remove: async ({ executorId }) => {
      await executorsReady;
      const id = brand<RemoteExecutorId>(executorId);
      const meta = metaMap.get(id);
      if (meta?.source !== "configured") return false;
      sqlite.write("DELETE FROM executors WHERE id = ?", id);
      metaMap.delete(id);
      await executorManager.unregister(id);
      syncExecutors();
      return true;
    },
    connect: async ({ executorId }) => {
      await executorsReady;
      const id = brand<RemoteExecutorId>(executorId);
      await executorManager.connect(id);
      syncExecutors();
      return toEntry(executorManager.executors.get(id)!);
    },
    listDirectory: async ({ executorId, path, includeFiles, includeHidden }) => {
      const client = await getRemoteFilePickerClient(executorId);
      const listing = await client.list({ path, includeFiles, includeHidden });
      return stampFilePickerListing(listing, identity.id, brand<RemoteExecutorId>(executorId));
    },
    createDirectory: async ({ executorId, parentPath, name }) => {
      const client = await getRemoteFilePickerClient(executorId);
      const created = await client.createDirectory({ parentPath, name });
      return {
        path: stampFilePickerPath(created.path, identity.id, brand<RemoteExecutorId>(executorId)),
      };
    },
  });
});

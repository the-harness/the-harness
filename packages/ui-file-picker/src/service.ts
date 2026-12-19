import { inject, optionalInject } from "@harness/di";
import type { FsExecutorId, OsFsPath } from "@harness/fs";
import { UiGatewayService } from "@harness/gateway/ui";
import { RpcClientService, type RpcClient } from "@harness/rpc";
import { UiStorageService } from "@harness/ui-storage";
import {
  FilePickerRpcContract,
  type FilePickerListing,
} from "@harness/workspace-fs/file-picker-contract";
import { effectScope, onScopeDispose, shallowRef, type Ref } from "vue";
import { z } from "zod";
import { createFilePickerMenu } from "./menus.ts";

function parentDirectory(folder: string): string {
  const trimmed = folder.trim().replace(/[\\/]+$/, "");
  const sepIndex = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (sepIndex < 0) return "";
  if (sepIndex === 0) return trimmed.slice(0, 1);
  if (sepIndex === 2 && /^[A-Za-z]:/.test(trimmed)) return trimmed.slice(0, 3);
  return trimmed.slice(0, sepIndex);
}

function isInternalHarnessPath(folder: string): boolean {
  return /(?:^|[\\/])\.harness(?:[\\/]|$)/.test(folder);
}

export type { FilePickerMenuContext } from "./menus.ts";

export interface FilePickerBackend {
  list(options?: {
    readonly path?: string;
    readonly includeFiles?: boolean;
    readonly includeHidden?: boolean;
  }): Promise<FilePickerListing>;
  createDirectory(parentPath: string, name: string): Promise<OsFsPath>;
  resolveSavePath?(
    directory: string,
    name: string,
  ): Promise<{ readonly path: OsFsPath; readonly exists: boolean }>;
}

export interface FilePickerOptions {
  readonly mode?: "file" | "directory";
  readonly title?: string;
  readonly initialPath?: string;
  readonly confirmLabel?: string;
  readonly executorId?: FsExecutorId;
  readonly rpc?: RpcClientService;
  readonly backend?: FilePickerBackend;
}

export interface FilePickerHeaderAction {
  readonly id: string;
  readonly icon: string;
  readonly title: string;
  readonly run: () => void | Promise<void>;
}

export interface FilePickerDialogOptions extends Omit<FilePickerOptions, "mode"> {
  readonly initialName?: string;
  readonly filters?: Readonly<Record<string, readonly string[]>>;
  readonly headerActions?: readonly FilePickerHeaderAction[];
}

export interface FilePickerOpenOptions extends FilePickerDialogOptions {
  readonly mode?: "file" | "directory" | "any";
  readonly multiple?: boolean;
}

export interface FilePickerSession extends FilePickerDialogOptions {
  readonly mode: "file" | "directory" | "any" | "save";
  readonly title: string;
  readonly confirmLabel: string;
  readonly multiple?: boolean;
  readonly selectDirectoryRows?: boolean;
  readonly resolve: (result: OsFsPath | readonly OsFsPath[] | undefined) => void;
}

export class UiFilePickerService {
  readonly menu = createFilePickerMenu();
  readonly activeSession: Ref<FilePickerSession | null> = shallowRef(null);
  private readonly gateway = optionalInject(UiGatewayService);
  private readonly local = optionalInject(UiStorageService)?.use("core:ui-file-picker:local", {
    lastPickerParent: z.string().default(""),
  });
  private fallbackLastPickerParent = "";
  private readonly defaultRpc = inject(RpcClientService);
  private readonly rpc = this.defaultRpc.use(FilePickerRpcContract);
  private readonly rpcScope = effectScope(true);
  private readonly rpcClients = new WeakMap<
    RpcClientService,
    RpcClient<typeof FilePickerRpcContract>
  >();

  private retired = false;

  constructor() {
    onScopeDispose(() => {
      this.retired = true;
      this.activeSession.value?.resolve(undefined);
      this.rpcScope.stop();
    });
  }

  private savedPickerParent(): string | undefined {
    const saved = this.local ? this.local.lastPickerParent : this.fallbackLastPickerParent;
    return saved && !isInternalHarnessPath(saved) ? saved : undefined;
  }

  private persistPickedParent(folder: OsFsPath): void {
    if (folder.executorId !== undefined) return;
    const defaultId = this.gateway?.defaultHarnessId.value;
    if (defaultId && folder.harnessId !== defaultId) return;
    const parent = parentDirectory(folder.path);
    if (parent && !isInternalHarnessPath(folder.path) && !isInternalHarnessPath(parent)) {
      if (this.local) this.local.lastPickerParent = parent;
      else this.fallbackLastPickerParent = parent;
    }
  }

  async pick(options: FilePickerOptions = {}): Promise<OsFsPath | undefined> {
    const mode = options.mode ?? "file";
    const label = mode === "directory" ? "Select Folder" : "Select File";
    return (
      await this.show({
        ...options,
        mode,
        title: options.title ?? label,
        confirmLabel: options.confirmLabel ?? label,
      })
    )?.[0];
  }

  pickFolder(options: Omit<FilePickerOptions, "mode"> = {}): Promise<OsFsPath | undefined> {
    return this.pick({ ...options, mode: "directory" });
  }

  pickFile(options: Omit<FilePickerOptions, "mode"> = {}): Promise<OsFsPath | undefined> {
    return this.pick({ ...options, mode: "file" });
  }

  pickOpen(
    options: FilePickerOpenOptions = {},
    signal?: AbortSignal,
  ): Promise<readonly OsFsPath[] | undefined> {
    return this.show(
      {
        ...options,
        mode: options.mode ?? "file",
        title: options.title ?? "Open",
        confirmLabel: options.confirmLabel ?? "Open",
        selectDirectoryRows: true,
      },
      signal,
    );
  }

  async pickSavePath(
    options: FilePickerDialogOptions = {},
    signal?: AbortSignal,
  ): Promise<OsFsPath | undefined> {
    return (
      await this.show(
        {
          ...options,
          mode: "save",
          title: options.title ?? "Save As",
          confirmLabel: options.confirmLabel ?? "Save",
        },
        signal,
      )
    )?.[0];
  }

  private show(options: Omit<FilePickerSession, "resolve">, signal?: AbortSignal) {
    if (this.retired || signal?.aborted) return Promise.resolve(undefined);
    this.activeSession.value?.resolve(undefined);
    const isDefaultLocal =
      options.executorId === undefined &&
      options.backend === undefined &&
      (!options.rpc || options.rpc === this.defaultRpc);
    const initialPath =
      options.initialPath || (isDefaultLocal ? (this.savedPickerParent() ?? "~") : undefined);
    return new Promise<readonly OsFsPath[] | undefined>((resolve) => {
      const onAbort = () => session.resolve(undefined);
      const session: FilePickerSession = {
        ...options,
        initialPath,
        resolve: (result) => {
          signal?.removeEventListener("abort", onAbort);
          if (this.activeSession.value !== session) return;
          this.activeSession.value = null;
          const picked =
            result === undefined ? undefined : Array.isArray(result) ? result : [result];
          if (options.mode === "directory" && !options.backend && picked?.[0]) {
            this.persistPickedParent(picked[0]);
          }
          resolve(picked);
        },
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.activeSession.value = session;
      if (signal?.aborted) onAbort();
    });
  }

  private get activeRpc(): RpcClient<typeof FilePickerRpcContract> {
    const customRpc = this.activeSession.value?.rpc;
    if (!customRpc) return this.rpc;
    let client = this.rpcClients.get(customRpc);
    if (!client) {
      client = this.rpcScope.run(() => customRpc.use(FilePickerRpcContract))!;
      this.rpcClients.set(customRpc, client);
    }
    return client;
  }

  async list(
    options: {
      readonly executorId?: FsExecutorId;
      readonly path?: string;
      readonly includeFiles?: boolean;
      readonly includeHidden?: boolean;
    } = {},
  ): Promise<FilePickerListing> {
    const backend = this.activeSession.value?.backend;
    if (backend) return await backend.list(options);
    const executorId = options.executorId ?? this.activeSession.value?.executorId;
    return await this.activeRpc.list({
      ...(executorId !== undefined ? { executorId } : {}),
      path: options.path,
      includeFiles: options.includeFiles,
      includeHidden: options.includeHidden,
    });
  }

  async createDirectory(
    parentPath: string,
    name: string,
    executorId?: FsExecutorId,
  ): Promise<OsFsPath> {
    const backend = this.activeSession.value?.backend;
    if (backend) return await backend.createDirectory(parentPath, name);
    const targetExecutor = executorId ?? this.activeSession.value?.executorId;
    const result = await this.activeRpc.createDirectory({
      ...(targetExecutor !== undefined ? { executorId: targetExecutor } : {}),
      parentPath,
      name,
    });
    return result.path;
  }

  resolveSavePath(
    directory: string,
    name: string,
    executorId?: FsExecutorId,
  ): Promise<{ readonly path: OsFsPath; readonly exists: boolean }> {
    const backend = this.activeSession.value?.backend;
    if (backend) {
      if (backend.resolveSavePath) {
        return backend.resolveSavePath(directory, name);
      }
      return Promise.reject(
        new Error("Save path resolution is not supported by this file picker backend"),
      );
    }
    const targetExecutor = executorId ?? this.activeSession.value?.executorId;
    return this.activeRpc.resolveSavePath({
      ...(targetExecutor !== undefined ? { executorId: targetExecutor } : {}),
      directory,
      name,
    });
  }
}

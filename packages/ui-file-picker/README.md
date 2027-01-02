```ts
interface FilePickerBackend {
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

interface FilePickerOptions {
  readonly mode?: "file" | "directory";
  readonly title?: string;
  readonly initialPath?: string;
  readonly confirmLabel?: string;
  readonly executorId?: FsExecutorId;
  readonly rpc?: RpcClientService;
  readonly backend?: FilePickerBackend;
}

interface FilePickerHeaderAction {
  readonly id: string;
  readonly icon: string;
  readonly title: string;
  readonly run: () => void | Promise<void>;
}

interface FilePickerDialogOptions extends Omit<FilePickerOptions, "mode"> {
  readonly initialName?: string;
  readonly filters?: Readonly<Record<string, readonly string[]>>;
  readonly headerActions?: readonly FilePickerHeaderAction[];
}

interface FilePickerOpenOptions extends FilePickerDialogOptions {
  readonly mode?: "file" | "directory" | "any";
  readonly multiple?: boolean;
}

interface FilePickerSession extends FilePickerDialogOptions {
  readonly mode: "file" | "directory" | "any" | "save";
  readonly title: string;
  readonly confirmLabel: string;
  readonly multiple?: boolean;
  readonly selectDirectoryRows?: boolean;
  readonly resolve: (result: OsFsPath | readonly OsFsPath[] | undefined) => void;
}

interface FilePickerMenuContext {
  readonly directory: OsFsPath;
  readonly path?: OsFsPath;
  readonly directoryEntry: boolean;
  readonly selectable: boolean;
  readonly selected: boolean;
  readonly multiple: boolean;
  readonly includeHidden: boolean;
  readonly open: () => void;
  readonly select: () => void;
  readonly refresh: () => Promise<void>;
  readonly toggleHidden: () => void;
  readonly createFolder: () => void;
}

class UiFilePickerService {
  readonly menu: Menu<FilePickerMenuContext, "selection" | "directory">; // Scoped file-dialog menu contributions.
  readonly activeSession: Ref<FilePickerSession | null>;
  pick(options?: FilePickerOptions): Promise<OsFsPath | undefined>; // Open file/folder picker dialog
  pickFolder(options?: Omit<FilePickerOptions, "mode">): Promise<OsFsPath | undefined>;
  pickFile(options?: Omit<FilePickerOptions, "mode">): Promise<OsFsPath | undefined>;
  pickOpen(
    options?: FilePickerOpenOptions,
    signal?: AbortSignal,
  ): Promise<readonly OsFsPath[] | undefined>;
  pickSavePath(
    options?: FilePickerDialogOptions,
    signal?: AbortSignal,
  ): Promise<OsFsPath | undefined>;
  list(options?: {
    readonly executorId?: FsExecutorId;
    readonly path?: string;
    readonly includeFiles?: boolean;
    readonly includeHidden?: boolean;
  }): Promise<FilePickerListing>;
  createDirectory(parentPath: string, name: string, executorId?: FsExecutorId): Promise<OsFsPath>;
  resolveSavePath(
    directory: string,
    name: string,
    executorId?: FsExecutorId,
  ): Promise<{ readonly path: OsFsPath; readonly exists: boolean }>;
}
```

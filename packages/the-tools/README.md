```ts
// .
const useFsNamespace: (options: {
  readonly name: string;
  readonly description?: string;
  readonly resolvePath: (rawPath: string) => FsPath;
  readonly defaultLsRoot?: () => Promise<string[]>;
  readonly readonly?: boolean;
}) => void; // registers an FS namespace on PtcNamespacesService
const useScratchNamespace: (dir: () => string) => void; // registers Scratch namespace backed by the given directory getter
const useExecutorNamespaces: () => void; // registers Local/remote Executor namespaces (FS + Bash) on PtcNamespacesService
const fsDeclaration: PtcDeclaration; // shared FsReadCapabilities/FsWriteCapabilities type declarations
function createOsPathResolver(root: OsFsPath): (rawPath: string) => OsFsPath;
function createReadCapabilities(options: { readonly fs: FsService; readonly resolvePath: (rawPath: string) => FsPath; readonly ctx: PtcExecutionContext; readonly defaultLsRoot?: () => Promise<string[]> }): Record<string, unknown>;
function createWriteCapabilities(options: { readonly fs: FsService; readonly resolvePath: (rawPath: string) => FsPath; readonly ctx: PtcExecutionContext }): Record<string, unknown>;

// ./executor
function setup(): void; // registers the-bash StreamServerService handler in executor session Scope
```

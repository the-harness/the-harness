```ts
type WorkspaceId = Branded<"WorkspaceId">;

interface WorkspaceExecutor {
  readonly executorId?: FsExecutorId; // undefined = local OS
  readonly prefix?: string; // Tool prefix when 2+ executors are configured
  readonly folders: readonly OsFsPath[]; // Non-empty; folders[0] is the executor's default cwd
}

interface Workspace {
  readonly id: WorkspaceId;
  readonly name: string;
  readonly executors: readonly WorkspaceExecutor[]; // Unique executorId per entry (may be empty)
  readonly defaultPresetId?: string; // Default coding agent for new sessions; falls back to global default when unset
}

function workspaceFolders(workspace: Pick<Workspace, "executors"> | undefined): readonly OsFsPath[]; // Flat ordered list of all folders across executors
const ValidOsFsPathSchema: z.ZodType<OsFsPath>; // Alias for validated OsFsPath.schema()
function createWorkspaceSchema(harnessId?: HarnessId): z.ZodType<Workspace>; // Validates executor grouping, folder executorId match, and optional harnessId pin
const WorkspaceSchema: z.ZodType<Workspace>;

class WorkspaceCatalog {
  readonly host: SyncedArrayHost<Workspace>; // Ordered Workspace list persisted via @harness/variants in SQLite workspaces table
  readonly items: ShallowReactive<readonly Workspace[]>;
  resolveBinding(id: WorkspaceId | undefined): Workspace | undefined; // Explicit bindings must match; only an omitted ID selects the first workspace
  resolve(id: WorkspaceId | undefined): Workspace | undefined; // Falls back to the first workspace if not found
}

// @harness/workspace-catalog/access
class WorkspaceAccessResource extends AccessResource {
  readonly workspaceId: WorkspaceId;
}

// @harness/workspace-catalog/types: runtime-free entry for Workspace / WorkspaceExecutor / WorkspaceSchema / workspaceFolders
```

```ts
type WorkspaceId = Branded<"WorkspaceId">;

interface Workspace {
  readonly id: WorkspaceId;
  readonly name: string;
  readonly folders: readonly string[]; // At least 1 absolute path; folders[0] is the primary root
  readonly instructions: string;
  readonly defaultPresetId?: string; // Default coding agent for new sessions; falls back to global default when unset
}

class WorkspaceCatalog {
  readonly host: SyncedArrayHost<Workspace>; // Ordered Workspace list; persisted immediately on change (SQLite workspaces table)
  readonly items: ShallowReactive<readonly Workspace[]>;
  resolve(id: WorkspaceId | undefined): Workspace | undefined; // Falls back to the first workspace if not found
}

// @harness/workspace-catalog/types: runtime-free entry for Workspace / WorkspaceSchema
```

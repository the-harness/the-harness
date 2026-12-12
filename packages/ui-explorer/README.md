```ts
class UiExplorerService {
  revealFile(path: string): Promise<boolean>; // Expand and select an existing file in current workspace without opening editor; returns false if outside workspace or missing
}

// Native command files.reveal(path: string): Promise<boolean> delegates to revealFile.
const FilesPanel: Component;
const SessionsPanel: Component;
const WorkspacePanel: Component;

const useFilesRevealCommand: () => void; // Register files.reveal command
const useWorkspaceSecondarySidebar: () => void; // Register workspace secondary sidebar data source
const useWorkspacePrimaryView: () => void; // Register workspace primary view
const useFilesPanel: () => void; // Register Files right panel
const useCreateWorkspaceCommand: () => void; // Register create-workspace command
const useAddRemoteWorkspaceCommand: () => void; // Register add-remote-workspace command
const useSessionsPanelAddRemoteAction: () => void; // Contribute add-remote-workspace action to Conversations panel
const useSessionsPanelCreateWorkspaceAction: () => void; // Contribute create-workspace action to Conversations panel
const useSessionsWorkbench: () => void; // Register Conversations panel
```

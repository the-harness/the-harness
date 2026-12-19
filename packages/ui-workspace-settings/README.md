```ts
const WorkspacePanel: Component;
const WorkspaceAgentSelect: Component;

function openWorkspaceConfig(tabs: UiTabsService, workspaceService: UiWorkspaceService, workspace: { id: WorkspaceId }): void;
function createWorkspaceFromPicker(filePicker: UiFilePickerService, tabs: UiTabsService, workspaces: UiWorkspaceService, options?: { readonly onRemote?: () => void | Promise<void> }): Promise<Workspace | undefined>;

const useWorkspacePrimaryView: () => void; // Register workspace primary view
const useCreateWorkspaceCommand: () => void; // Register create-workspace command
const useSessionsPanelCreateWorkspaceAction: () => void; // Contribute create-workspace action to Sessions panel
```

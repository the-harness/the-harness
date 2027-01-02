```ts
class WorkspaceTabDescriptor extends TabDescriptor {
  readonly workspaceId: WorkspaceId;
  readonly title?: string;
}

const WorkspacePanel: Component;
const WorkspaceAgentSelect: Component;

function openWorkspaceConfig(tabs: UiTabsService, workspaceService: UiWorkspaceManagerService, workspace: { id: WorkspaceId }): void;
function createWorkspaceFromPicker(filePicker: UiFilePickerService, tabs: UiTabsService, workspaces: UiWorkspaceManagerService, options?: { readonly onRemote?: () => void | Promise<void> }): Promise<Workspace | undefined>;

const useWorkspacePrimaryView: () => void; // Register workspace primary view
const useCreateWorkspaceCommand: () => void; // Register create-workspace command
const useSessionsPanelCreateWorkspaceAction: () => void; // Contribute create-workspace action to Sessions panel
```

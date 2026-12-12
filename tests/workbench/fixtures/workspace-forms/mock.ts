import { computed, reactive, ref } from "vue";

export class StateSyncClientService {}
export class UiWorkspaceService {}
export class UiWorkbenchService {}
export class UiFilePickerService {}
export const AgentPresetStateSyncContract = {};

const workspaces = reactive([
  { id: "first", name: "First workspace", folders: [], instructions: "", defaultPresetId: "agent-a" },
  { id: "second", name: "Second workspace", folders: [], instructions: "", defaultPresetId: "agent-b" },
]);
const primaryTarget = ref({ kind: "workspace", id: "first" });
const activeWorkspaceId = ref("first");
const catalog = ref([
  { id: "agent-a", name: "Agent A", description: "General purpose coding agent" },
  { id: "agent-b", name: "Agent B", description: "Review and maintenance agent" },
]);
const workspace = {
  activeWorkspaceId,
  currentWorkspace: computed(() => workspaces.find(item => item.id === activeWorkspaceId.value) ?? workspaces[0]),
  getWorkspace: (id: string) => workspaces.find(item => item.id === id),
  folderMenu: { resolve: () => [] },
  renameWorkspace: (id: string, name: string) => { workspaces.find(item => item.id === id)!.name = name; },
  updateInstructions: (id: string, instructions: string) => { workspaces.find(item => item.id === id)!.instructions = instructions; },
  updateDefaultPreset: (id: string, preset: string) => { workspaces.find(item => item.id === id)!.defaultPresetId = preset; },
};
const services = new Map<unknown, unknown>([
  [StateSyncClientService, { use: () => ({ presets: reactive({ value: catalog, synced: true }) }) }],
  [UiWorkspaceService, workspace],
  [UiWorkbenchService, { primaryTarget }],
  [UiFilePickerService, { pickFolder: async () => undefined }],
]);
export const useService = (id: unknown) => services.get(id as typeof StateSyncClientService);
export const useOptionalService = useService;
export const fixture = {
  workspaces, catalog, primaryTarget,
  selectWorkspace: (id: string) => { primaryTarget.value = { kind: "workspace", id }; },
  replaceCatalog: () => { catalog.value = [{ id: "agent-c", name: "Agent C", description: "Newly configured agent" }]; },
};

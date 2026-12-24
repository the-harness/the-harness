import { computed, reactive, ref } from "vue";

export class StateSyncClientService {}
export class UiWorkspaceManagerService {}
export class UiTabsService {}
export class UiFilePickerService {}
export const AgentPresetStateSyncContract = {};

const workspaces = reactive([
  { id: "first", name: "First workspace", executors: [{ folders: [] }], defaultPresetId: "agent-a" },
  { id: "second", name: "Second workspace", executors: [{ folders: [] }], defaultPresetId: "agent-b" },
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
  updateWorkspace: (id: string, patch: { name?: string; defaultPresetId?: string | undefined }) => {
    const target = workspaces.find(item => item.id === id);
    if (!target) return false;
    if ("name" in patch && patch.name !== undefined) target.name = patch.name;
    if ("defaultPresetId" in patch) target.defaultPresetId = patch.defaultPresetId ?? "";
    return true;
  },
};
const services = new Map<unknown, unknown>([
  [StateSyncClientService, { use: () => ({ presets: reactive({ value: catalog, synced: true }) }) }],
  [UiWorkspaceManagerService, workspace],
  [UiTabsService, { primaryTarget }],
  [UiFilePickerService, { pickFolder: async () => undefined }],
]);
export const useService = (id: unknown) => services.get(id as typeof StateSyncClientService);
export const useOptionalService = useService;
export const fixture = {
  workspaces, catalog, primaryTarget,
  selectWorkspace: (id: string) => { primaryTarget.value = { kind: "workspace", id }; },
  replaceCatalog: () => { catalog.value = [{ id: "agent-c", name: "Agent C", description: "Newly configured agent" }]; },
};

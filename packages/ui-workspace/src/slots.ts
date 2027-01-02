import { defineUiSlot } from "@harness/ui-di";
import type { WorkspaceId } from "@harness/workspace-catalog/types";

// Extensible: rows appended to the workspace settings editor; rows use its vs-setting-* classes.
export const WorkspaceSettingsSlot = defineUiSlot<{ readonly workspaceId: WorkspaceId }>();

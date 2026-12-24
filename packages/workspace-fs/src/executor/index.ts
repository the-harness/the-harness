import { useServices } from "@harness/di";
import { WorkspaceBrowseService } from "../node-services.ts";
import { useNodeFilePickerRpcHandlers, useNodeWorkspaceBrowseRpcHandlers } from "../node-handlers.ts";

export function setup(): void {
  useServices([WorkspaceBrowseService]);
  useNodeWorkspaceBrowseRpcHandlers();
  useNodeFilePickerRpcHandlers();
}

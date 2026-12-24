import { useServices } from "@harness/di";
import { useNodeFsHandlers } from "../node-handlers.ts";
import { NodeFsService } from "../service.ts";

export function setup(): void {
  useServices([NodeFsService]);
  useNodeFsHandlers();
}

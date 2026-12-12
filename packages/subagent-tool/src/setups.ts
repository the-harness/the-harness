import { defineSetup, inject } from "@harness/di";
import { SessionManager } from "@harness/session-manager";
import { SubagentService } from "@harness/subagent";
import { ToolCallService } from "@harness/tool-call";
import { createSubagentTool } from "./index.ts";

export const useSubagentTool = defineSetup(() => {
  inject(ToolCallService).useTool(
    createSubagentTool(inject(SubagentService), inject(SessionManager)),
  );
});

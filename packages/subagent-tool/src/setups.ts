import { resolve } from "node:path";
import { CwdService } from "@harness/cwd";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { OsFsPath } from "@harness/fs";
import { HarnessIdentityService } from "@harness/harness-identity";
import { SessionManager } from "@harness/session-manager";
import { SubagentService } from "@harness/subagent";
import { ToolCallService } from "@harness/tool-call";
import { createSubagentTool } from "./index.ts";

export const useSubagentTool = defineSetup(() => {
  const identity = optionalInject(HarnessIdentityService);
  const cwd = optionalInject(CwdService);
  inject(ToolCallService).useTool(
    createSubagentTool(inject(SubagentService), inject(SessionManager), {
      resolvePresetPath: identity
        ? (raw) =>
            OsFsPath.create({
              harnessId: identity.id,
              path: cwd ? cwd.resolve(raw) : resolve(raw),
            })
        : undefined,
    }),
  );
});

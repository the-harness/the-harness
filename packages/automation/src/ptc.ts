import { defineSetup, inject } from "@harness/di";
import { FsService, OsFsPath } from "@harness/fs";
import { HarnessIdentityService } from "@harness/harness-identity";
import { type PtcExecutionContext } from "@harness/ptc-namespaces";
import { usePtcNamespace } from "@harness/ptc-namespaces/setups";
import {
  createOsPathResolver,
  createReadCapabilities,
  createWriteCapabilities,
} from "@harness/the-tools";
import { AutomationService } from "./service.ts";

const AUTOMATION_DECLARATIONS = `// Read the \`automation\` skill via SkillFs before using Automation.
declare const Automation: ...;`;

export const useAutomationPtcNamespace = defineSetup(() => {
  const service = inject(AutomationService);
  const fs = inject(FsService);
  const harnessId = inject(HarnessIdentityService).id;

  const resolvePath = (rawPath: string) => {
    const rootDir = service.automationsDir;
    if (!rootDir) {
      throw new Error("Automations directory is not configured on AutomationService");
    }
    return createOsPathResolver(OsFsPath.create({ harnessId, path: rootDir }))(rawPath);
  };

  usePtcNamespace({
    name: "Automation",
    description: "Manage global automation directories (<id>/index.ts + logs/) and runtime control",
    declarations: AUTOMATION_DECLARATIONS,
    create(ctx: PtcExecutionContext) {
      return {
        ...createReadCapabilities({ fs, resolvePath, ctx }),
        ...createWriteCapabilities({ fs, resolvePath, ctx }),
        list: async () => {
          await service.reloadDirectory();
          return service.itemsHost.items;
        },
        runs: (automationId?: string, limit?: number) =>
          service.listRuns({ automationId, limit }),
        log: (runId: string, tailLines?: number) => service.readRunLog(runId, tailLines),
        trigger: (id: string, payload?: unknown) => service.trigger(id, payload),
        setEnabled: async (id: string, enabled: boolean) => {
          service.setEnabled(id, enabled);
        },
        cancelRun: (runId: string) => service.cancelRun(runId),
        resetState: async (id: string) => {
          service.resetState(id);
        },
        reload: () => service.reloadDirectory(),
      };
    },
  });
});

import type { Scope } from "@harness/di";
import { UiWorkbenchService } from "@harness/ui-workbench";
import { appScope } from "./app-scope.ts";

export async function openContributedReport() {
  const root = appScope();
  const workbench = root.get(UiWorkbenchService);
  const owner = root.createChild();
  await owner.ready();
  const original = owner.createChild();
  await original.ready();
  const panelId = "contributed-report";

  function register(scope: Scope, title: string) {
    scope.run(() =>
      workbench.use({
        id: "contributed-report-fixture",
        panels: [
          {
            id: panelId,
            title,
            icon: "i-codicon-report",
            location: "within",
            component: () => `${title} content`,
          },
        ],
      }),
    );
  }

  register(original, "Original report");
  workbench.open(panelId);
  return {
    async replace() {
      const replacement = owner.createChild();
      await replacement.ready();
      register(replacement, "Updated report");
      original.dispose();
    },
    dispose() {
      owner.dispose();
    },
  };
}

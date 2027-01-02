import { UiCommandsService } from "@harness/ui-commands";
import { UiScmService } from "@harness/ui-scm";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import { activeWorkspaceScope } from "./workspace-scope.ts";

export function installScm() {
  const scope = activeWorkspaceScope();
  scope.get(UiScmService).registerProviderSource(() => [{
    handle: "audit", label: "Audit Repository", inputValue: "Draft", groups: new Map(),
    acceptInputCommand: { command: "audit.submit" },
  }]);
  scope.run(() => scope.get(UiCommandsService).useCommand("audit.submit", () => {}));
  scope.get(UiSecondarySidebarService).open("changes");
}

import { UiCommandsService } from "@harness/ui-commands";
import { UiScmService } from "@harness/ui-scm";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import { activeWorkspaceScope } from "./workspace-scope.ts";

let opens = 0;

export function installScm() {
  const scope = activeWorkspaceScope();
  scope.get(UiScmService).registerProviderSource(() => [{
    handle: "next-keyboard", label: "Keyboard Repository", inputValue: "Draft",
    groups: new Map([["changes", { label: "Changes", resources: ["alpha.ts", "beta.ts"].map(name => ({
      resourceUri: { scheme: "file", path: `/workspace/${name}`, fsPath: `/workspace/${name}`, toString: () => `file:///workspace/${name}` },
      command: { command: "next-keyboard.open" },
    })) }]]),
  }]);
  scope.run(() => scope.get(UiCommandsService).useCommand("next-keyboard.open", () => { opens++; }));
  scope.get(UiSecondarySidebarService).open("changes");
}

export function openCount() { return opens; }

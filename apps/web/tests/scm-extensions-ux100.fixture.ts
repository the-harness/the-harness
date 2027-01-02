import { UiCommandsService } from "@harness/ui-commands";
import { UiExtensionsService } from "@harness/extensions/ui";
import { MenuAction } from "@harness/ui-menu";
import { UiScmService } from "@harness/ui-scm";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import { activeWorkspaceScope } from "./workspace-scope.ts";
import { appScope } from "./app-scope.ts";

export function installScm(failing = false) {
  const scope = activeWorkspaceScope();
  scope.get(UiScmService).registerProviderSource(() => [{
    handle: "keyboard-audit", label: "Keyboard Repository", inputValue: "Draft", groups: new Map([
      ["changes", { label: "Changes", resources: [{
        resourceUri: { scheme: "file", path: "/workspace/changed.ts", fsPath: "/workspace/changed.ts", toString: () => "file:///workspace/changed.ts" },
        command: { command: "keyboard-audit.open" },
      }] }],
    ]),
    acceptInputCommand: { command: "keyboard-audit.submit" },
  }]);
  scope.run(() => {
    const commands = scope.get(UiCommandsService);
    commands.useCommand("keyboard-audit.submit", () => { if (failing) throw new Error("Commit rejected: authentication required"); });
    commands.useCommand("keyboard-audit.open", () => { if (failing) throw new Error("Changes could not be opened"); });
  });
  scope.get(UiSecondarySidebarService).open("changes");
}

export function openPlugin() {
  appScope().get(UiExtensionsService).open({ id: "audit.ux100", name: "Audit Extension" });
}

export function installFailingAction() {
  const scope = appScope();
  scope.run(() => scope.get(UiExtensionsService).menu.groups.primary.use((_context, next) => [
    MenuAction.create({ id: "failure-audit", label: "Inspect Extension", run: async () => { throw new Error("Extension inspection failed"); } }),
    ...next(),
  ]));
}

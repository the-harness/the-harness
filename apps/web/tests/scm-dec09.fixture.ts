import { reactive } from "vue";
import { UiCommandsService } from "@harness/ui-commands";
import { UiScmService } from "@harness/ui-scm";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import { activeWorkspaceScope } from "./workspace-scope.ts";

const calls: string[] = [];
const resource = (name: string) => ({
  resourceUri: { scheme: "file", path: `/workspace/core/src/${name}`, fsPath: `/workspace/core/src/${name}`, toString: () => `file:///workspace/core/src/${name}` },
  command: { command: "scm-dec09.open" },
});
const providers = reactive([
  { handle: "scm-dec09-core", label: "Git",
    inputValue: "Draft core", acceptInputCommand: { command: "scm-dec09.submit" },
    groups: new Map([["changes", { label: "Changes", resources: [resource("alpha.ts"), resource("beta.ts"), resource("gamma.ts")] }]]) },
  { handle: "scm-dec09-tools", label: "Git",
    inputValue: "Draft tools", acceptInputCommand: { command: "scm-dec09.submit" },
    groups: new Map([["changes", { label: "Changes", resources: [resource("tool.ts")] }]]) },
]);

export function install() {
  calls.length = 0;
  const scope = activeWorkspaceScope();
  scope.get(UiScmService).registerProviderSource(() => providers);
  scope.run(() => {
    for (const action of ["submit", "open"])
      scope.get(UiCommandsService).useCommand(`scm-dec09.${action}`, () => { calls.push(action); });
  });
  scope.get(UiSecondarySidebarService).open("changes");
}

export function snapshot() { return { calls: [...calls] }; }
export function removeFirst() { providers[0]!.groups.get("changes")!.resources.shift(); }
export function removeFocused() { providers[0]!.groups.get("changes")!.resources.splice(1, 1); }

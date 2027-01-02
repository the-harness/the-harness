import { reactive } from "vue";
import { UiCommandsService } from "@harness/ui-commands";
import { UiScmService } from "@harness/ui-scm";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import { activeWorkspaceScope } from "./workspace-scope.ts";

const calls: string[] = [];
const providers = reactive([
  { handle: "metadata-core", label: "Git", rootPath: "/workspace/core", selected: true,
    inputValue: "Draft core", groups: new Map(),
    statusBarCommands: [{ command: "metadata.branch", title: "$(git-branch) main*", tooltip: "Checkout Branch" }] },
  { handle: "metadata-tools", label: "Git", rootPath: "/workspace/tools", selected: false,
    inputValue: "Draft tools", groups: new Map(),
    statusBarCommands: [{ command: "metadata.tools", title: "$(git-branch) tools-dev", tooltip: "Checkout Tools Branch" }] },
]);

export function install() {
  calls.length = 0;
  const scope = activeWorkspaceScope();
  scope.run(() => {
    scope.get(UiScmService).registerProviderSource(() => providers);
    scope.get(UiCommandsService).useCommand("metadata.branch", () => { calls.push("branch"); });
    scope.get(UiCommandsService).useCommand("metadata.tools", () => { calls.push("tools"); });
  });
  scope.get(UiSecondarySidebarService).open("changes");
}

export function snapshot() {
  return { calls: [...calls], selected: providers.map(provider => provider.selected) };
}

export function changeBranchTitle() {
  providers[0]!.statusBarCommands[0]!.title = "$(git-branch) updated-main";
}

export function installCollidingGroups() {
  const scope = activeWorkspaceScope();
  const groups = [
    { handle: 1, groupId: "changes", label: "Numeric changes" },
    { handle: "1", groupId: "changes", label: "Text changes" },
    { handle: "source:core", groupId: "changes", label: "Incoming changes" },
    { handle: "source", groupId: "core:changes", label: "Outgoing changes" },
  ].map(({ handle, groupId, label }) => ({
    handle, label, inputValue: "", inputVisible: false,
    groups: new Map([[groupId, { label, resources: [`/workspace/${label}.ts`] }]]),
  }));
  scope.run(() => scope.get(UiScmService).registerProviderSource(() => groups));
}

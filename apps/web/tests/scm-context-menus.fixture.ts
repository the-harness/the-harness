import { UiCommandsService } from "@harness/ui-commands";
import { UiScmService, type ScmProvider } from "@harness/ui-scm";
import { MenuAction } from "@harness/ui-menu";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import { shallowRef } from "vue";
import { activeWorkspaceScope } from "./workspace-scope.ts";

const providers = shallowRef<ScmProvider[]>([]);
const opened: string[] = [];

export function install(): void {
  const scope = activeWorkspaceScope();
  providers.value = ["First", "Second"].map((name) => ({
    handle: name, label: `${name} Repository`, inputValue: "",
    groups: new Map([["changes", { label: "Changes", resources: [{
      resourceUri: { scheme: "fixture", path: "/file.txt", fsPath: "/file.txt", toString: () => "fixture:/file.txt" },
      command: { command: `fixture.open.${name}` },
    }] }]]),
  }));
  scope.get(UiScmService).registerProviderSource(() => providers.value);
  scope.run(() => {
    for (const provider of providers.value) {
      scope.get(UiCommandsService).useCommand(`fixture.open.${provider.handle}`, () => { opened.push(String(provider.handle)); });
    }
  });
  scope.get(UiSecondarySidebarService).open("changes");
}

export function calls() { return opened; }
export function removeSecond() { providers.value = providers.value.slice(0, 1); }

export function overrideResourceMenu(): void {
  const scope = activeWorkspaceScope();
  scope.run(() => scope.get(UiScmService).menu.groups.resource.use(() => [
    MenuAction.create({ id: "override", label: "Extension Action", run: () => { opened.push("Override"); } }),
  ]));
}

export function replaceSecond(): void {
  const second = providers.value[1]!;
  providers.value = [providers.value[0]!, { ...second }];
}

export function installCollidingGroupKeys(): void {
  const scope = activeWorkspaceScope();
  providers.value = [
    { handle: "repo:one", label: "First Repository", inputValue: "", groups: new Map([["changes", { label: "Changes", resources: ["/workspace/first.txt"] }]]) },
    { handle: "repo", label: "Second Repository", inputValue: "", groups: new Map([["one:changes", { label: "Changes", resources: ["/workspace/second.txt"] }]]) },
  ];
  scope.get(UiScmService).registerProviderSource(() => providers.value);
  scope.get(UiSecondarySidebarService).open("changes");
}

export function installReadonlyInput(): void {
  const scope = activeWorkspaceScope();
  providers.value = [{
    handle: "readonly", label: "Readonly Repository", inputValue: "Pending draft", inputEnabled: false,
    acceptInputCommand: { command: "fixture.readonly.submit" }, groups: new Map(),
  }];
  scope.get(UiScmService).registerProviderSource(() => providers.value);
  scope.run(() => scope.get(UiCommandsService).useCommand("fixture.readonly.submit", () => { opened.push("submitted"); }));
  scope.get(UiSecondarySidebarService).open("changes");
}

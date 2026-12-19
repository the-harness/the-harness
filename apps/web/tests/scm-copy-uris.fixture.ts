import { UiScmService } from "@harness/ui-scm";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import { appScope } from "./app-scope.ts";

export function install(): void {
  const scope = appScope();
  scope.get(UiScmService).registerProviderSource(() => [{
    handle: "remote", label: "Remote Repository", inputValue: "",
    groups: new Map([["changes", { label: "Remote Changes", resources: [{ resourceUri: {
      scheme: "vscode-remote", path: "/project/main.ts", fsPath: "/project/main.ts",
      toString: () => "vscode-remote://ssh-remote+dev/project/main.ts?revision=HEAD",
    } }] }]]),
  }]);
  scope.get(UiSecondarySidebarService).open("changes");
}

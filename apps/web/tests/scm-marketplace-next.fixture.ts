import { UiCommandsService } from "@harness/ui-commands";
import { UiScmService } from "@harness/ui-scm";
import { UiWorkbenchService } from "@harness/ui-workbench";
import { appScope } from "./app-scope.ts";

let opens = 0;

export function installScm() {
  const scope = appScope();
  scope.get(UiScmService).registerProviderSource(() => [{
    handle: "next-keyboard", label: "Keyboard Repository", inputValue: "Draft",
    groups: new Map([["changes", { label: "Changes", resources: ["alpha.ts", "beta.ts"].map(name => ({
      resourceUri: { scheme: "file", path: `/workspace/${name}`, fsPath: `/workspace/${name}`, toString: () => `file:///workspace/${name}` },
      command: { command: "next-keyboard.open" },
    })) }]]),
  }]);
  scope.run(() => scope.get(UiCommandsService).useCommand("next-keyboard.open", () => { opens++; }));
  scope.get(UiWorkbenchService).open("changes");
}

export function openCount() { return opens; }

import { VscodeConfigService } from "@harness/vscode-config";
import { UiWorkspaceService } from "@harness/ui-workspace";
import { appScope } from "./app-scope.ts";

export function configure(root: string) {
  appScope().get(UiWorkspaceService).openFolder(root);
  const config = appScope().get(VscodeConfigService);
  config.set("git.branchPrefix", "audit/");
  config.set("git.branchValidationRegex", "^audit/[A-Za-z0-9_-]+$");
  config.set("git.branchRandomName.enable", true);
  config.set("git.branchRandomName.dictionary", ["adjectives", "animals", "numbers"]);
}

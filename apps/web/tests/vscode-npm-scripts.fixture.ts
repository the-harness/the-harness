import { VscodeConfigService } from "@harness/vscode-config";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiWorkspaceService } from "@harness/ui-workspace";
import { appScope } from "./app-scope.ts";

export function configureNpm(runFromFolder = false) {
  const config = appScope().get(VscodeConfigService);
  config.set("npm.autoDetect", "on");
  config.set("npm.enableRunFromFolder", runFromFolder);
  config.set("npm.packageManager", "npm");
  config.set("npm.scriptRunner", "npm");
  config.set("npm.fetchOnlinePackageInfo", false);
}

export function workspaceReady() {
  const scope = appScope();
  const sessions = scope.get(UiSessionManagerService);
  return scope.get(UiWorkspaceService).synced.value && sessions.synced.value;
}

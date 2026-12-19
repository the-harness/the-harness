import { VscodeConfigService } from "@harness/vscode-config";
import { appScope } from "./app-scope.ts";

export function configureNpmDebug() {
  const config = appScope().get(VscodeConfigService);
  config.set("npm.autoDetect", "on");
  config.set("npm.packageManager", "npm");
  config.set("npm.scriptRunner", "npm");
  config.set("npm.fetchOnlinePackageInfo", false);
}

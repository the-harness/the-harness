import { VscodeConfigService } from "@harness/vscode-config";
import { appScope } from "./app-scope.ts";

export function configureNpmHover(enabled: boolean) {
  const config = appScope().get(VscodeConfigService);
  config.set("npm.scriptHover", enabled);
  config.set("npm.fetchOnlinePackageInfo", false);
}

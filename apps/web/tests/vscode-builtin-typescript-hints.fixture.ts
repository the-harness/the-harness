import { VscodeConfigService } from "@harness/vscode-config";
import { appScope } from "./app-scope.ts";

export function configureHints(enabled: boolean) {
  const config = appScope().get(VscodeConfigService);
  config.set("js/ts.inlayHints.parameterNames.enabled", enabled ? "all" : "none");
  config.set("js/ts.inlayHints.variableTypes.enabled", enabled);
  config.set("js/ts.inlayHints.functionLikeReturnTypes.enabled", enabled);
}

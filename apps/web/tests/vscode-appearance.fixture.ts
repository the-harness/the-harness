import { TabDescriptor, UiTabsService } from "@harness/ui-workbench";
import { variant } from "@harness/variants";
import { RpcClientService } from "@harness/rpc";
import { VscodeWindowCompatService } from "@harness/vscode-window-compat";
import { Uri } from "@harness/vscode-workspace-compat";
import { activeContributions } from "@harness/vscode-contributions/contribution-state";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import { ExtHostRpcContract } from "../../../packages/vscode-ext-host/src/rpc.ts";
import { VscodeConfigService } from "@harness/vscode-config";
import { appScope } from "./app-scope.ts";
import { addRootWhenSynced } from "./app-workspace.fixture.ts";


let vscodeConfig: VscodeConfigService | undefined;
function appConfig(): VscodeConfigService {
  const scope = appScope();
  return (vscodeConfig ??= scope.get(VscodeConfigService));
}

export async function loadThemes(directory: string) {
  const scope = appScope();
  const scanned = await scope.run(() =>
    scope
      .get(RpcClientService)
      .use(ExtHostRpcContract)
      .scanExtensions({ extensionsDir: directory }),
  );
  if (!scanned.some((extension) => extension.id === "vscode.theme-monokai"))
    throw new Error("Official Monokai was not scanned");
  await scope.get(ExtensionHostClientService).refreshContributions();
}

export async function openDocument(root: string, name = "appearance.ts") {
  const scope = appScope();
  await addRootWhenSynced(root);
  await scope.get(VscodeWindowCompatService).showTextDocument(Uri.file(`${root}/${name}`));
}

export function snapshot() {
  const config = appConfig();
  return {
    selectedTheme: config.get("workbench.colorTheme"),
    selectedIcons: config.get("workbench.iconTheme"),
    appliedTheme: activeContributions.value?.themeName,
  };
}

@variant("fixture:appearance:iconless")
class IconlessTab extends TabDescriptor {
  get key() { return "appearance:iconless"; }
  get defaultTitle() { return "No icon"; }
}

export function openIconlessTab() {
  const scope = appScope();
  scope.run(() => {
    const tabs = scope.get(UiTabsService);
    tabs.useRenderer({ descriptor: IconlessTab, component: () => null, icon: "" });
    tabs.open(new IconlessTab());
  });
}

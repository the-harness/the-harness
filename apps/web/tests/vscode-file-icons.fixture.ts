import {
  createExtensionContributions,
  type ExtensionContributionSnapshot,
} from "@harness/vscode-contributions";
import { RpcClientService } from "@harness/rpc";
import { createTestSession } from "./local-session-catalog.ts";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { VscodeWindowCompatService } from "@harness/vscode-window-compat";
import { Uri } from "@harness/vscode-workspace-compat";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import { ExtHostRpcContract } from "../../../packages/vscode-ext-host/src/rpc.ts";
import { VscodeConfigService } from "@harness/vscode-config";
import { appScope } from "./app-scope.ts";
import { resolveAppOsPath } from "./app-workspace.fixture.ts";

let adapter: Awaited<ReturnType<typeof createExtensionContributions>>;
export async function installIcons(
  snapshots: ExtensionContributionSnapshot[],
  options?: { themeKind?: "dark" | "light" },
) {
  adapter?.dispose();
  adapter = await createExtensionContributions(snapshots, options);
}
export function selectIconTheme(id: string) {
  adapter.setIconTheme(id);
}
export function iconClass(
  path: string,
  options?: { folder?: boolean; expanded?: boolean; root?: boolean },
) {
  return adapter.getFileIconClass(path, options);
}
export async function inspectIcon(path: string, color?: string) {
  const icon = document.createElement("span");
  icon.className = adapter.getFileIconClass(path)!;
  icon.style.cssText = "display:inline-block;width:24px;height:24px";
  if (color) icon.style.color = color;
  document.body.appendChild(icon);
  const before = getComputedStyle(icon, "::before");
  await document.fonts.load(`16px ${before.fontFamily}`);
  const result = {
    content: before.content,
    image: getComputedStyle(icon).backgroundImage,
    mask: getComputedStyle(icon).maskImage,
    color: getComputedStyle(icon).color,
    background: getComputedStyle(icon).backgroundColor,
    font: before.fontFamily,
    fontSize: before.fontSize,
    loaded: document.fonts.check(`16px ${before.fontFamily}`),
    className: icon.className,
  };
  icon.remove();
  return result;
}


let vscodeConfig: VscodeConfigService | undefined;
function appConfig(): VscodeConfigService {
  const scope = appScope();
  return (vscodeConfig ??= scope.get(VscodeConfigService));
}

export async function scanAndRefresh(builtins: string, extensions: string) {
  const scope = appScope();
  const rpc = scope.run(() => scope.get(RpcClientService).use(ExtHostRpcContract));
  const official = await rpc.scanExtensions({ extensionsDir: builtins });
  const custom = await rpc.scanExtensions({ extensionsDir: extensions });
  await scope.get(ExtensionHostClientService).refreshContributions();
  return {
    official: official.map((manifest) => manifest.id),
    custom: custom.map((manifest) => manifest.id),
  };
}

export function configureAppearance(color: string, icon: string) {
  const config = appConfig();
  config.set("workbench.colorTheme", color, "workspace");
  config.set("workbench.iconTheme", icon, "workspace");
}

export async function openWorkspace(root: string) {
  const scope = appScope();
  const workspace = scope.get(UiWorkspaceManagerService).openFolder(await resolveAppOsPath(root));
  createTestSession(scope, workspace.id);
}

export async function openDocument(path: string) {
  await appScope().get(VscodeWindowCompatService).showTextDocument(Uri.file(path));
}

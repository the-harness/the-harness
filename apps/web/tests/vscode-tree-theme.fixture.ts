import { createExtensionContributions, type ExtensionContributionSnapshot } from "@harness/vscode-contributions";

let adapter: Awaited<ReturnType<typeof createExtensionContributions>>;
export async function installThemes(snapshots: ExtensionContributionSnapshot[]) {
  adapter = await createExtensionContributions(snapshots);
}
export function selectTheme(id: string) {
  adapter.setTheme(id);
  const kind = adapter.colorTheme?.uiTheme;
  document.documentElement.dataset.theme = kind === "vs" || kind === "hc-light" ? "light" : "dark";
}

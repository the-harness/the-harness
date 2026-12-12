```ts
interface ExtensionMenuContext {
  readonly extension: ExtensionInfo;
}

class UiExtensionsService {
  readonly extensions: ComputedRef<readonly ExtensionInfo[] | undefined>; // Synced extension list; undefined before ready
  readonly menu: Menu<ExtensionMenuContext, "primary" | "manage">; // Per-extension actions; primary renders as main button in list row and details page, others go to gear menu and secondary buttons on details page
  readonly titleMenu: Menu<void, "install" | "actions">; // Extensions panel title menu; default groups are empty
  readonly panelSections: Set<Component<{ query: string }>>; // Extra section components for Extensions panel
  readonly detailSections: Set<Component<{ extension: ExtensionInfo }>>; // Extra section components for extension details page
  readonly host?: string; // Remote host name; undefined when local
  perform(task: () => Promise<void>): Promise<void>; // Run management task and notify on failure
  isInstalling(reference: string): boolean; // Whether source reference is installing; progress shared between list and details
  isManaging(id: string): boolean; // Whether extension is enabling, disabling, refreshing, or uninstalling; shared busy state
  install(source: ExtensionSource): Promise<void>; // Install and open details
  enable(id: string): Promise<void>;
  disable(id: string): Promise<void>;
  refresh(id: string): Promise<void>;
  uninstall(id: string): Promise<void>;
  open(extension: Pick<ExtensionInfo, "id" | "name">): void; // Open details tab
}

// @harness/ui-extensions/workbench
const useExtensionDetailsTabRenderer: () => void; // Register extension details tab renderer
const useExtensionsPanel: () => void; // Register Extensions left panel
const useShowExtensionsCommand: () => void; // Register show-extensions command
const useFolderExtensionInstallMenu: () => void; // Contribute install-from-folder action to Extensions title menu
const useFolderExtensionReloadMenu: () => void; // Contribute Reload action to folder extension manage menu
const useInstallExtensionFolderCommand: () => void; // Register install-extension-folder command
```

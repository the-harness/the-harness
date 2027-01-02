```ts
class KimiPluginSource extends ExtensionSource {
  readonly location: string; // local directory, GitHub URL, or HTTP .zip URL
  readonly sha256sum?: string;
  readonly displayName?: string;
  readonly iconUrl?: string;
}

class KimiPluginSkillSource extends SkillSource {
  readonly pluginId: string;
  readonly skillInstructions?: string;
}

class KimiPluginRegistry {
  readonly plugins: ComputedRef<readonly KimiPluginManifest[]>;
  register(manifest: KimiPluginManifest): () => void;
  isMcpEnabled(pluginId: string, serverName: string): boolean;
  setMcpEnabled(pluginId: string, serverName: string, enabled: boolean): void;
}

function fetchKimiMarketplace(url?: string): Promise<readonly KimiMarketplaceEntry[]>; // fetches the official Kimi plugin marketplace listing
const useKimiPluginSource: (options: { readonly directory: string }) => void; // registers KimiPluginSource provider with ExtensionService
const useKimiPluginContributions: () => void; // mounts enabled plugin capabilities onto common session services via SessionManager
const useKimiPluginAgentContributions: () => void; // in a non-draft session: plugin prompt sections, session-start skills, and external hooks on the agent
const useKimiPluginsRpc: () => void; // registers Kimi plugin management RPC endpoints
const useKimiPluginsStateSync: () => void; // registers Kimi plugin state-sync endpoints
```

```ts
// @harness/kimi-plugins/ui
const KimiMarketplaceSection: Component<{ readonly query: string }>;
const KimiMarketplaceSettings: Component;
const KimiPluginDetails: Component<{ readonly extension: ExtensionInfo }>;
```

```ts
// @harness/kimi-plugins/workbench
const useKimiPluginsInstallMenu: () => void; // registers Kimi Plugin install and marketplace menu items
const useKimiMarketplaceDetailsTab: () => void; // registers Kimi Marketplace details tab renderer
const useKimiMarketplacePanelSection: () => void; // registers Kimi Marketplace sidebar section
const useKimiPluginDetailSection: () => void; // registers Kimi Plugin detail page section
const useBrowseKimiMarketplaceCommand: () => void; // registers Browse Kimi Marketplace command
const useInstallKimiPluginCommand: () => void; // registers Install Kimi Plugin command
const useKimiMarketplaceSettings: () => void; // registers Kimi Marketplace settings item
```

```ts
class KimiPluginSource extends PluginSource {
  readonly location: string; // 本地目录、GitHub URL 或 HTTP .zip URL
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

function fetchKimiMarketplace(url?: string): Promise<readonly KimiMarketplaceEntry[]>; // 拉取 Kimi 官方插件市场列表
function useKimiPluginSource(options: { readonly directory: string }): void; // 向 PluginService 注册 KimiPluginSource 提供者
function useKimiPluginContributions(): void; // 通过 SessionManager 向会话通用服务挂载已启用插件的能力
function useKimiPluginsHandlers(): void; // 注册 Kimi 插件管理 RPC 与状态同步端点
```

```ts
// @harness/kimi-plugins/ui
const KimiMarketplaceSection: Component<{ readonly query: string }>;
const KimiMarketplaceSettings: Component;
const KimiPluginDetails: Component<{ readonly plugin: PluginInfo }>;
```

```ts
// @harness/kimi-plugins/workbench
function useKimiPluginsWorkbench(): void; // 注册 Kimi Plugin 安装入口、市场区块、设置项与详情页能力区块
```

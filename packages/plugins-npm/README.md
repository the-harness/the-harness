```ts
class NpmPluginSource extends PluginSource {
  readonly spec: string; // npm 包名和可选的版本或标签
}

const NpmPluginsRpc; // checkUpdates、update({ id, version })
const NpmPluginsStateSync; // updates：插件 ID 到可更新版本
```

```ts
// @harness/plugins-npm
interface NpmPluginSourceOptions {
  readonly directory: string; // 托管 npm 安装目录
}

function useNpmPluginSource(options: NpmPluginSourceOptions): void; // 在插件管理 Scope 中注册 npm 来源及其更新端点；只有跟踪标签的插件可更新
```

```ts
// @harness/plugins-npm/workbench
function useNpmPluginsWorkbench(): void; // 贡献 npm 安装入口、检查更新菜单项和插件的 Update 操作
```

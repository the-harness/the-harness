```ts
interface PluginMenuContext {
  readonly plugin: PluginInfo;
}

class UiExtensionsService {
  readonly plugins: ComputedRef<readonly PluginInfo[] | undefined>; // 同步中的插件列表；未就绪时为 undefined
  readonly menu: Menu<PluginMenuContext, "primary" | "manage">; // 单个插件的操作；primary 显示为列表行和详情页的主按钮，其余组进入齿轮菜单并在详情页显示为次按钮
  readonly titleMenu: Menu<void, "install" | "actions">; // Extensions 面板标题菜单，默认组为空
  readonly panelSections: Set<Component<{ query: string }>>; // Extensions 面板附加 section 组件集合
  readonly detailSections: Set<Component<{ plugin: PluginInfo }>>; // 详情页附加区块组件集合
  readonly host?: string; // 远程宿主名，本机时为 undefined
  perform(task: () => Promise<void>): Promise<void>; // 执行管理操作，失败时通知
  install(source: PluginSource): Promise<void>; // 安装并打开详情
  enable(id: string): Promise<void>;
  disable(id: string): Promise<void>;
  refresh(id: string): Promise<void>;
  uninstall(id: string): Promise<void>;
  open(plugin: Pick<PluginInfo, "id" | "name">): void; // 打开详情标签页
}

function useExtensionsWorkbench(): void; // 注册 Extensions 面板、详情标签页与内置的文件夹来源入口
```

```ts
// 可扩展来源变体；来源包通过 @variant 注册来源类型。
// @harness/plugins/types
abstract class PluginSource extends ExtensibleVariants {
  abstract label(): string; // 来源标签
  abstract reference(): string; // 用于显示的目录或软件包定位信息
  abstract icon(): string; // 图标类名
}

// 核心内置来源。
class FolderPluginSource extends PluginSource {
  readonly path: string; // Harness 宿主上的绝对目录
}

interface PluginInfo {
  id: string;
  name: string;
  description?: string;
  version: string;
  iconUrl?: string;
  source: PluginSource;
  enabled: boolean;
  activeVersion?: string;
  activeEntries?: Record<string, string>; // 已生效的附加入口名到激活代次
  state: "loading" | "enabled" | "disabled" | "failed";
  error?: string;
}

interface PluginModule {
  setup(): void; // 导出为命名函数；在插件 Scope 中同步执行，可调用 inject() 和 onScopeDispose()
}

const PluginsRpc; // install、enable、disable、refresh、uninstall
const PluginsStateSync; // plugins：只读插件列表
```

```ts
// @harness/plugins
interface PluginPackage<S extends PluginSource = PluginSource> {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly version: string;
  readonly iconUrl?: string;
  readonly source: S;
  readonly root: string; // 插件包目录
  readonly entry?: string; // 服务端入口
}

// 可扩展接口：某一来源变体的宿主实现。
interface PluginProvider<S extends PluginSource = PluginSource> {
  readonly source: abstract new (...args: any[]) => S; // 处理的来源变体类
  install(source: S): Promise<PluginPackage<S>>; // 获取插件包并读取清单
  refresh?(pkg: PluginPackage<S>): Promise<PluginPackage<S>>; // 启用或刷新前重新解析；未提供时沿用原包
  mount?(pkg: PluginPackage<S>): void; // 在插件 EffectScope 中挂载非 JS 入口插件；未提供时由宿主加载 pkg.entry
  remove?(pkg: PluginPackage<S>): Promise<void>; // 清理来源管理的文件
}

function readPluginPackage<S extends PluginSource>(directory: string, source: S): Promise<PluginPackage<S>>; // 读取并校验插件清单
const pluginNamePattern: RegExp; // 插件包名格式

// 可扩展接口：由宿主解析并加载可选的包子路径入口。
interface PluginEntryLoader {
  readonly conditions: readonly string[]; // 用于解析条件导出
  load(path: string): unknown; // 加载已解析的文件，可返回 Promise
}

interface PluginServiceOptions {
  readonly load: (entry: string, root: string) => Promise<unknown>; // 宿主负责重新加载模块
  readonly entries?: Readonly<Record<`./${string}`, PluginEntryLoader>>; // 宿主支持的附加入口
}

// 每个 Harness 实例在插件管理 Scope 中注册一个服务。
class PluginService {
  constructor(options: PluginServiceOptions);
  readonly plugins: ComputedRef<readonly PluginInfo[]>; // 已安装插件及其运行状态
  useProvider<S extends PluginSource>(provider: PluginProvider<S>): void; // 在当前 EffectScope 中注册来源，内置 FolderPluginSource
  readEntry(subpath: string, revision: string): unknown; // 读取指定代次的生效入口，缺失时返回 undefined
  install(source: PluginSource): Promise<PluginInfo>; // 安装并启用，返回已安装的插件
  enable(id: string): Promise<void>;
  disable(id: string): Promise<void>;
  refresh(id: string): Promise<void>; // 经来源重新解析包；已启用时重新挂载
  replace(id: string, next: (pkg: PluginPackage) => Promise<PluginPackage>): Promise<void>; // 替换为 next 返回的包；已启用时挂载新包，根目录变化时经来源清理被替换的包
  uninstall(id: string): Promise<void>;
}

function usePluginsHandlers(): void; // 注册管理 RPC 与插件列表同步端点
```

```ts
class UiPluginClient {
  readonly plugins: ComputedRef<readonly PluginInfo[] | undefined>; // 已安装插件的状态同步
  readonly rpc: RpcClientService; // 插件来源的 RPC 通道
  readonly stateSync: StateSyncClientService; // 插件来源的状态同步通道
  install(source: PluginSource): Promise<PluginInfo>;
  enable(id: string): Promise<void>;
  disable(id: string): Promise<void>;
  refresh(id: string): Promise<void>;
  uninstall(id: string): Promise<void>;
}

// @harness/plugins/web
interface WebPluginModule {
  setup(): void; // 在浏览器插件 Scope 中同步执行
}

function useWebPlugins(): void; // 加载和卸载已启用插件的浏览器入口

// @harness/plugins/web-entry
const webPluginEntry: "./web";
const pluginWebEntryPrefix: "/api/plugins/web/";
```

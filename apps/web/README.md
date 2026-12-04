```ts
function createWebServer(options?: InlineConfig): Promise<WebServer>; // 鉴权外层 HTTP/WS 入口；内部 Vite 使用 middleware/custom，不独立监听
interface WebServer {
  readonly accessToken: AccessTokenService; // 同一 DB 复用持久 token；可由 HARNESS_TOKEN 覆盖，--reset-token 重置默认 token
  readonly loginUrl: Readonly<Ref<string | undefined>>; // 启动登录链接，优先 HARNESS_ORIGIN，否则使用监听地址和实际端口
  readonly database: SqliteService; // 外层持有的共享连接与写入队列，业务 HMR 仅借用
  readonly httpServer: HttpServer; // 唯一网络监听入口
  readonly vite: ViteDevServer; // 内部模块与 HMR 运行时
  listen(): Promise<void>; // 监听配置端口，端口占用时失败
  close(): Promise<void>; // 关闭连接、Vite 和接入 scope
}
interface ServerOptions {
  readonly accessToken?: AccessTokenService; // 借用宿主 token；独立 scope 使用其 DB 的默认 token 或 HARNESS_TOKEN
  readonly database?: SqliteService; // 借用宿主数据库；未提供时自行打开 HARNESS_CHAT_DB
  readonly extensionHostWorkerPath?: string; // 扩展宿主 worker 入口
  readonly deepSeekApiKey?: string; // 内置 DeepSeek 的显式凭据，由 Web 启动入口读取 DEEPSEEK_API_KEY
  readonly mockLlm?: boolean; // 装配确定性模型，用于测试
  readonly loadWebPluginEntry?: (path: string) => Promise<string>; // 准备 Web 插件入口，默认在激活时打包
}
function createServerScope(options?: ServerOptions): Scope;
function resolveWebAccessOptions(options: WebAccessOptions): HttpAccessControlOptions; // 解析可信 origin 和可选固定密码；HARNESS_ORIGIN 指定反代公开 origin
function createServerOrigins(server: HttpServer | null, host?: string, protocol?: "http:" | "https:"): Readonly<Ref<readonly string[]>>; // 随 listening/close 事件更新实际监听 origin，protocol 默认 http:
interface WebAccessOptions {
  readonly origins: Readonly<Ref<readonly string[]>>; // 服务实际监听的响应式可信 origin
  readonly password?: string; // HARNESS_PASSWORD；未配置时使用后端统一 token 登录
}
```

```ts
function createServerScope(options?: ServerOptions): Scope; // DEEPSEEK_BASE_URL 配置 API 根地址；可选 DEEPSEEK_CATALOG_URL 独立指定完整模型目录 URL
function resolveWebAccessOptions(options: WebAccessOptions): HttpAccessControlOptions; // 解析 HttpAccessControlService 的 Web 部署配置；未配置凭据时生成并打印临时密码；HARNESS_ORIGIN 指定反代公开 origin
function createServerOrigins(server: HttpServer | null, host?: string, protocol?: "http:" | "https:"): Readonly<Ref<readonly string[]>>; // 随 listening/close 事件更新实际监听 origin，protocol 默认 http:
interface WebAccessOptions {
  readonly origins: Readonly<Ref<readonly string[]>>; // 服务实际监听的响应式可信 origin
  readonly password?: string; // HARNESS_PASSWORD；浏览器登录密码
  readonly token?: string; // HARNESS_TOKEN；Bearer 凭据，无 password 时也可用于登录
}
const notesSettings: readonly ["core:notes", { readonly enabled: z.ZodDefault<z.ZodBoolean> }]; // 笔记扩展设置参数元组
```

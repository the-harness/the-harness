```ts
class SessionTitleService {
  constructor(sessionId: string); // 在该会话的 Scope 内提供，Scope 销毁时中止标题生成
  generateTitle(input: string | readonly ContentBlock[], options?: { readonly signal?: AbortSignal }): void; // 若尚无标题则写入规则占位并异步调用 LLM 生成标题
  rename(title: string): void; // 手动重命名并中止进行中的自动生成
}
```

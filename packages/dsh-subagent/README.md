```ts
class DshSubagentService {
  readonly isSubagent: boolean;
  readonly depth: number;
  readonly maxDepth: number;
  readonly maxActiveSubagents: number;
  identityContext(options?: { readonly teamEnabled?: boolean }): string; // 生成 subagent:identity 运行时上下文
  delegationContext(): string | undefined; // 子代理权限与消息归属声明
  depthContext(toolName: string): string | undefined; // 达到最大委托深度时的提示
  waitForTreeWork(): Promise<void>; // 同一委托树中的子代理全部空闲或当前服务销毁时结束等待
}

function useDshSubagent(options?: { readonly maxDepth?: number; readonly maxActiveSubagents?: number }): void; // 注册 DSH 子代理与协作工具
```

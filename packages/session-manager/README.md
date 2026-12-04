```ts
interface SessionSetupInput {
  readonly id: string;
  readonly scope: Scope; // 该会话的 Scope
}

interface SessionManagerHooks {
  readonly setup: HookSlot<SessionSetupInput>; // 作为每个会话 Scope 的 DI setup 执行；已有 Scope 随注册变化重跑，重新 provide 的服务保留实例
}

class SessionManager {
  readonly hooks: SessionManagerHooks;
  useSessionSetup(setup: (input: SessionSetupInput) => void): void; // 在当前 EffectScope 中注册 hooks.setup 处理函数并总是继续后续处理函数
  get(id: string): Scope | undefined; // SessionCatalog 中的会话（含草稿）在加入目录时创建 Scope，删除时销毁
}
```

```ts
// @harness/session-manager/handlers
function useSessionsHandlers(): void; // 注册 SessionsStateSyncContract 与 SessionsRpcContract 服务端实现
```

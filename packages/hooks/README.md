```ts
class HookSlot<TInput, TResult = void> {
  use(handler: HookHandler<TInput, TResult>, position?: HookPosition): HookAnchor; // 要求活动 EffectScope，在该 Scope 中注册处理函数，随 Scope 自动卸载
  run(
    input: TInput,
    ...args: [TResult] extends [void]
      ? [terminal?: HookTerminal<TInput, TResult>]
      : [terminal: HookTerminal<TInput, TResult>]
  ): TResult; // 按洋葱圈顺序执行处理函数并汇聚到 terminal；在 setup 中调用时，处理函数列表变化会重跑该 setup
}

interface HookPosition {
  before?: HookAnchor;
  after?: HookAnchor;
}
```

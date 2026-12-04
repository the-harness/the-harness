```ts
class BatchMeta extends ExtensibleFields {}

interface ContextBatch {
  readonly index: number;
  readonly messages: readonly Message[];
  readonly meta: BatchMeta; // 对元数据的修改仅对当前 context 生效
}

interface ContextCursor {
  readonly batchIndex: number; // batchCount 表示 pending
  readonly messageCount?: number; // 保留的消息数，缺省保留整个 batch 或 pending
  readonly nextMessageId?: string; // 校验游标后的第一条消息，位置发生变化时拒绝创建分支
}

interface ContextReadOptions {
  readonly before?: number; // 仅读取 index < before 的 batch
}

class Context {
  readonly id: string;
  readonly batchCount: number;
  readonly pending: Message[]; // 内存中的当前响应式 pending messages（shallowReactive 数组）
  readonly hooks: ContextHooks;
  constructor(options?: ContextOptions);
  batch(): ContextBatch; // 取走 pending 并交给 hooks.batch，由内层提交新 batch
  unbatch(expectedBatch?: ContextBatch): void; // 撤回最近一个 batch，将其中的消息放回 pending 头部；提供 expectedBatch 时仅当其仍为当前 head 才撤回
  readBackward(options?: ContextReadOptions): AsyncIterable<ContextBatch>; // 从后往前异步读取已打包的 batches
  fork(options?: ContextForkOptions): Promise<ContextOptions>; // 在源 context 的作用域存活时从当前位置或指定游标创建独立 context，返回构造配置
}

interface ContextHooks {
  readonly batch: HookSlot<readonly Message[], ContextBatch>; // 输入是取走的 pending；hook 用 next(messages) 在本次同步调用中提交批次
}
```

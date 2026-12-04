```ts
interface ContextSourceOptions {
  readonly formatUpdate?: (next: Message, previous: Message) => Message | undefined; // 自定义变更消息，默认直接发送 next
  readonly formatRemoval?: (previous: Message) => Message | undefined; // 自定义撤回消息；SystemMessage(sectionId) 默认发送空内容撤回，其余默认不发送
}

class ContextInjectionService {
  useSource(id: string, source: MaybeRefOrGetter<Message | undefined>, options?: ContextSourceOptions): void; // 在当前 EffectScope 注册上下文源，Scope 销毁自动注销并回退外层同名源
}

function useContextInjection(): ContextInjectionService; // 获取或挂载当前 Scope 的 ContextInjectionService
```

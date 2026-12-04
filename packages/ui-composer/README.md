```ts
// 可拓展接口：注册输入框提交 hook
interface UiComposerHooks {
  readonly submitMessage: HookSlot<void>; // 发送、排队或 steer 后触发
}

class UiComposerService {
  readonly hooks: UiComposerHooks;
  readonly pendingInputs: ComputedRef<UserMessage[]>; // 当前会话顶部 Steer 队列（SyncedArrayClient）
  readonly queuedInputs: ComputedRef<UserMessage[]>; // 当前会话后续 Turn 排队队列（SyncedArrayClient）
  readonly draft: WritableComputedRef<readonly ContentBlock[]>; // 当前会话草稿内容块
  isInputInOptimisticWindow(id: string): boolean; // 判断该待发输入是否仍在乐观发送窗口内
  send(content?: readonly ContentBlock[] | UserMessage): Promise<void>;
  steer(content?: readonly ContentBlock[] | UserMessage): Promise<void>;
  steerQueued(index?: number): Promise<void>;
}

type SyncListTarget = "pending" | "queue";

function getDraftText(blocks: readonly ContentBlock[]): string;
function withDraftText(blocks: readonly ContentBlock[], text: string): readonly ContentBlock[];
function getPendingText(msg: UserMessage): string;
function getPendingImages(msg: UserMessage): readonly ImageBlock[];
function getPendingTurnGroup(msg: UserMessage): string;

const ChatComposer: Component;
interface ChatComposerFocusHandle {
  focus(options?: { atEnd?: boolean }): void; // 聚焦输入框，atEnd 将光标移到草稿末尾
}
const ChatComposerHeaderSlot: UiSlot<{ readonly sessionId?: string }>; // 队列下方、输入框上方槽位
const ChatComposerAboveInputSlot: UiSlot<{ readonly sessionId?: string }>; // 紧贴输入框顶部槽位
const ChatComposerToolbarLeftSlot: UiSlot<{ readonly sessionId?: string }>; // 输入框工具栏左侧槽位
const ChatComposerToolbarRightSlot: UiSlot<{ readonly sessionId?: string }>; // 输入框工具栏右侧槽位
const ChatComposerFooterSlot: UiSlot<{ readonly sessionId?: string }>; // 输入框下方槽位
const ChatComposerOverflowKey: InjectionKey<Ref<boolean>>; // 控制输入框容器在动画期间允许溢出
```

```ts
class UiChatTranscriptService {
  readonly messages: ComputedRef<readonly Message[]>; // 后端已提交历史与活跃 run 的原始 Message 序列
  readonly liveToolOutputs: ComputedRef<ReadonlyMap<string, string>>; // 活跃 run 中工具调用的实时增量输出（按 toolCallId 索引）
  readonly isRunning: ComputedRef<boolean>; // 当前是否存在活跃 run
  isStreaming(message: Message): boolean; // 判断该消息是否为当前活跃 run 中正在流式生成的 draft
  isActiveMessage(message: Message): boolean; // 判断该消息是否属于当前活跃 run
  hasMoreMessages(): boolean;
  loadOlder(): Promise<number>; // 从后端按需加载更早一页消息并返回新增条数
}

const AssistantMessageView: Component<{
  message: AssistantMessage;
  steps?: readonly AssistantMessage[];
  toolResults?: ReadonlyMap<string, ToolResultMessage>;
  liveOutputs?: ReadonlyMap<string, string>;
  streaming?: boolean;
  active?: boolean;
  sessionId?: string; // 消息所属会话，用于回合操作及工具调用
  toolSessionId?: string; // 嵌套记录的工具所属会话，省略时沿用 sessionId
}>;

// 将连续仅调用工具的助手步骤合并为渲染分组，保留原始 Message 与步骤列表
interface TranscriptEntry {
  readonly id: string;
  readonly message: Message;
  readonly steps?: readonly AssistantMessage[];
}

function groupTranscriptMessages(messages: readonly Message[]): TranscriptEntry[];
function getMessageText(message: Message): string;
function toToolCallItem(block: ToolCallBlock, result?: ToolResultMessage, liveOutput?: string, active?: boolean): ToolCallItem;

const ChatMessageSlot: UiSlot<{ readonly message: Message }>; // 单条消息渲染槽位
const ChatBlockSlot: UiSlot<{ readonly block: ContentBlock; readonly message: AssistantMessage; readonly streaming?: boolean }>; // 助手内容块渲染槽位
const ChatToolCallSlot: UiSlot<{ readonly tool: ToolCallItem; readonly sessionId?: string }>; // 工具调用及其所属会话，供渲染组件读取状态和执行操作
const ChatTurnActionsSlot: UiSlot<{ readonly message: AssistantMessage; readonly sessionId?: string }>; // 助手回合底部操作栏槽位，默认提供复制按钮
const ChatTranscript: Component<{
  readonly sessionId: string;
  readonly transcript?: UiChatTranscriptService;
  readonly notice?: string;
  readonly isRunning?: boolean; // 未提供 transcript 时的运行状态，用于显示等待回复提示
  readonly queuedCount?: number;
  readonly canEditUserMessage?: boolean;
}>;
```

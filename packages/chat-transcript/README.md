```ts
// @harness/chat-transcript/setups
const useChatTranscriptPendingWatch: () => void; // watches messages appended to context.pending during a run and pushes them to the stream
const useChatTranscriptRunWatch: () => void; // watches run start and resets stream state and watermark
const useChatTranscriptRunEndHook: () => void; // watches runEnd and pushes error and run_end events
const useChatTranscriptRetryErrorHook: () => void; // pushes reset_draft event on retry
const useChatTranscriptToolOutputHook: () => void; // pushes incremental tool output events
const useChatTranscriptNestedToolHook: () => void; // pushes nested tool call events and persists them to parent ToolResultMessage.meta
const useChatTranscriptBatchHook: () => void; // publishes user input messages for the turn when batched
const useChatTranscriptStreamChunkHook: () => void; // pushes streaming text and tool-call delta chunks
const useChatTranscriptOutputHook: () => void; // records message duration and pushes assistant replies and tool results
const useChatTranscriptRpcHandlers: () => void; // registers ChatTranscriptRpcContract
const useChatTranscriptStreamHandlers: () => void; // registers ChatTranscriptStreamContract
```

```ts

class ChatTranscriptService {
  readonly activeBefore: number | null; // batch watermark before the active run; null when idle
  subscribe(signal?: AbortSignal): AsyncIterable<ChatStreamEvent>; // subscribes to the persistent message stream scoped to the session lifetime
  loadMessages(options?: { readonly before?: number; readonly limit?: number }): Promise<ChatMessagesPage>; // loads history in reverse-chronological pages (excludes supplementary internal agent messages and unbatched user inputs); returns an empty page for drafts
}

// ./types
interface ChatMessagesPage {
  readonly messages: readonly SerializedVariant[];
  readonly nextBefore: number | null;
  readonly hasMore: boolean;
}

// Extensible variants: live session stream events
abstract class ChatStreamEvent extends ExtensibleVariants {}
class ChatMessageEvent extends ChatStreamEvent {
  readonly message: Message;
}
class ChatChunkEvent extends ChatStreamEvent {
  readonly chunk: LlmChunk;
}
class ChatResetDraftEvent extends ChatStreamEvent {}
class ChatToolStartEvent extends ChatStreamEvent {
  readonly call: ToolCallBlock;
  readonly caller: ToolCallCaller;
}
class ChatToolOutputEvent extends ChatStreamEvent {
  readonly id: string;
  readonly delta: string;
}
class ChatToolEndEvent extends ChatStreamEvent {
  readonly result: ToolResultMessage;
  readonly caller: ToolCallCaller;
}
class ChatErrorEvent extends ChatStreamEvent {
  readonly message: string;
}
class ChatRunEndEvent extends ChatStreamEvent {
  readonly end: ChatRunEnd;
}

// ./ui
class UiChatTranscriptService {
  readonly messages: ComputedRef<readonly Message[]>; // raw Message sequence combining committed backend history and the active run
  readonly liveToolOutputs: ComputedRef<ReadonlyMap<string, string>>; // live incremental tool outputs in the active run (indexed by toolCallId)
  readonly liveNestedTools: ComputedRef<ReadonlyMap<string, readonly NestedToolCallEntry[]>>; // nested sub-calls of parent tool calls in the active run
  readonly isRunning: ComputedRef<boolean>; // whether a run is currently active
  isStreaming(message: Message): boolean; // whether this message is a draft currently streaming in the active run
  isActiveMessage(message: Message): boolean; // whether this message belongs to the active run
  hasMoreMessages(): boolean;
  loadHistory(): Promise<void>; // resolves once recent history is ready; can be retried on session revisit after failure
  loadOlder(): Promise<number>; // loads an older page of messages from the backend and returns the number of added messages
}

const AssistantMessageView: Component<{
  message: AssistantMessage;
  steps?: readonly AssistantMessage[];
  toolResults?: ReadonlyMap<string, ToolResultMessage>;
  liveOutputs?: ReadonlyMap<string, string>;
  streaming?: boolean;
  active?: boolean;
  sessionId?: SessionId; // session the message belongs to, used for turn actions and tool calls
  toolSessionId?: SessionId; // session for nested tool records; defaults to sessionId when omitted
}>;

// Merges consecutive tool-call-only assistant steps into a render group while preserving the original Message and step list
interface TranscriptEntry {
  readonly id: string;
  readonly message: Message;
  readonly steps?: readonly AssistantMessage[];
}

function groupTranscriptMessages(messages: readonly Message[]): TranscriptEntry[];
function getMessageText(message: Message): string;
function toToolCallItem(block: ToolCallBlock, result?: ToolResultMessage, liveOutput?: string, active?: boolean): ToolCallItem;

const ChatMessageSlot: UiSlot<{ readonly message: Message }>; // single-message render slot
const ChatBlockSlot: UiSlot<{ readonly block: ContentBlock; readonly message: AssistantMessage; readonly streaming?: boolean }>; // assistant content-block render slot
const ChatToolCallSlot: UiSlot<{ readonly tool: ToolCallItem; readonly sessionId?: SessionId }>; // tool call and its session for rendering status and actions
const ChatTurnActionsSlot: UiSlot<{ readonly message: AssistantMessage; readonly sessionId?: SessionId }>; // assistant turn footer action bar slot (provides copy button by default)
const ChatTranscript: Component<{
  readonly sessionId: SessionId;
  readonly transcript?: UiChatTranscriptService;
  readonly notice?: string;
  readonly isRunning?: boolean; // known running state of the session; shows waiting indicator even before history loads
  readonly queuedCount?: number;
  readonly canEditUserMessage?: boolean;
}>;
```

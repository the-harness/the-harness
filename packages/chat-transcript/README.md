```ts
// @harness/chat-transcript/setups
const useChatTranscriptNoticeFilter: () => void; // excludes NoticeMessage entries from ModelInput requests
const useChatTranscriptStreamChunkHook: () => void; // records each step's start time for the duration field
const useChatTranscriptOutputHook: () => void; // records the step duration and resends the head
const useChatTranscriptToolCallHook: () => void; // persists nested tool calls onto the parent ToolResultMessage.meta
const useChatTranscriptRpcHandlers: () => void; // registers ChatTranscriptRpcContract in a non-draft session scope
const useChatTranscriptStreamHandlers: () => void; // registers ChatTranscriptStreamContract in a non-draft session scope
```

```ts

class ChatTranscriptService {
  subscribe(signal?: AbortSignal): AsyncIterable<ChatTranscriptUpdate>; // opens with a snapshot of the tail, then streams every commit or draft update
  loadMessages(options?: { readonly before?: number; readonly limit?: number }): Promise<ChatMessagesPage>; // reads history backwards, including the draft tail, excluding supplementary messages
  refresh(): void; // resends the head after an in-place meta change
}

// ./types
type NoticeSeverity = "info" | "success" | "warning" | "error";

class NoticeMessage extends Message { // variant "core:chat:notice"; displayed in transcript, excluded from LLM context
  readonly text: string;
  readonly severity?: NoticeSeverity;
  readonly triggersStep: boolean; // defaults to false
}

interface ChatMessagesPage {
  readonly startIndex: number; // index of the first entry in this page
  readonly entries: readonly ChatTranscriptEntry[]; // committed messages in ascending index order
  readonly nextBefore: number | null;
  readonly hasMore: boolean;
}

interface ChatTranscriptEntry {
  readonly index: number;
  readonly message: SerializedVariant;
}

// Extensible variants: live transcript events; every update mirrors the committed Context tail
abstract class ChatTranscriptEvent extends ExtensibleVariants {}

interface ChatTranscriptEventEntry {
  readonly index: number;
  readonly message: Message;
}
class ChatTranscriptUpdate extends ChatTranscriptEvent {
  readonly startIndex: number; // clients drop entries at or above this index before applying the messages
  readonly messages: readonly ChatTranscriptEventEntry[]; // a subscription's first frame is the committed tail from startIndex
  readonly hasMore?: boolean; // whether any visible messages exist before startIndex
}

// ./ui
class UiChatTranscriptService { // provided only in non-draft sessions
  readonly messages: ComputedRef<readonly Message[]>; // committed messages ordered by timeline index
  readonly activeTurnId: ShallowRef<MessageId | undefined>; // user turn currently visible near the top of the transcript viewport
  readonly jumpRequest: ShallowRef<{ readonly id: MessageId } | undefined>; // latest pending turn-jump request consumed by the mounted transcript view
  hasMoreMessages(): boolean;
  loadHistory(): Promise<void>; // starts the single subscription; its first frame is the committed tail, so no separate history read is needed
  jumpToTurn(id: MessageId): void; // asks the mounted transcript view to scroll to and focus the turn
  loadOlder(): Promise<number>; // loads an older page of messages from the backend and returns the number added
}

const AssistantMessageView: Component<{
  message: AssistantMessage;
  steps?: readonly AssistantMessage[];
  toolResults?: ReadonlyMap<ToolCallId, ToolResultMessage>;
  sessionId?: SessionId;
  toolSessionId?: SessionId; // session for nested tool records; defaults to sessionId when omitted
  streaming?: boolean;
}>;

// Merges consecutive tool-call-only assistant steps into a render group while preserving the original Message and step list
interface TranscriptEntry {
  readonly id: string;
  readonly message: Message;
  readonly steps?: readonly AssistantMessage[];
}

type ToolCallStatus = "running" | "ok" | "error";

interface ToolCallItem {
  readonly id: ToolCallId;
  readonly name: string;
  readonly target?: string;
  readonly output?: string;
  readonly images?: readonly ImageBlock[]; // Image references for tool result previews
  readonly status?: ToolCallStatus;
  readonly meta?: MessageMeta;
  readonly children?: readonly ToolCallItem[];
}

function groupTranscriptMessages(messages: readonly Message[]): TranscriptEntry[];
function getMessageText(message: Message): string;
function getMessageImages(message: UserMessage | ToolResultMessage): readonly ImageBlock[];
function toToolCallItem(
  block: ToolCallBlock,
  result?: ToolResultMessage,
  options?: { readonly streaming?: boolean; readonly status?: ToolCallStatus },
): ToolCallItem;

const ChatMessageSlot: UiSlot<{ readonly message: Message }>; // single-message render slot
const ChatBlockSlot: UiSlot<{ readonly block: ContentBlock; readonly message: AssistantMessage }>; // assistant content-block render slot
const ChatInlineBlockSlot: UiSlot<{ readonly block: ContentBlock; readonly sessionId?: SessionId }>; // shared inline TextBlock-subclass render slot (composer, queue, transcript; defaults to block.text)
const ChatToolCallSlot: UiSlot<{ readonly call: ToolCallBlock; readonly result?: ToolResultMessage; readonly status?: ToolCallStatus; readonly sessionId?: SessionId }>; // raw tool call block, optional result message, derived status, and session for rendering status and actions
const ChatPromptActionsSlot: UiSlot<{ readonly message: UserMessage; readonly sessionId?: SessionId }>; // user prompt action bar slot
const ChatTurnActionsSlot: UiSlot<{ readonly message: AssistantMessage; readonly sessionId?: SessionId }>; // assistant turn footer action bar slot (provides copy button by default)
const ChatTranscriptTailSlot: UiSlot<{ readonly sessionId: SessionId }>; // live session tail items rendered after committed transcript rows
const ChatTranscript: Component<{
  readonly sessionId: SessionId;
  readonly notice?: string;
  readonly queuedCount?: number;
  readonly isRunning?: boolean;
  readonly statusStep?: string;
  readonly suppressWorking?: boolean;
}>;
```

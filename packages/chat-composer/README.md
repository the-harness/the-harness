```ts
// @harness/chat-composer/contract
const ComposerDraftRpcContract: {
  get: RpcEndpoint<void, readonly ContentBlock[]>; // reads current session draft
  set: RpcEndpoint<{ readonly blocks: readonly ContentBlock[] }, void>; // writes current session draft (empty array clears)
};

// @harness/chat-composer/setups
const useChatComposerDraftRpcHandlers: () => void; // registers session draft RPC server handlers

// @harness/chat-composer/ui
// Extensible: register composer submit and keydown hooks
interface UiComposerHooks {
  readonly submit: HookSlot<UiComposerDelivery, Promise<boolean>>; // middleware chain for send/steer submission; return false to block, return true when handled
  readonly keydown: HookSlot<KeyboardEvent>; // middleware chain for non-IME keydown events; call next() to pass through to default composer key handling
}

interface ComposerSelection {
  readonly start: number;
  readonly end: number;
}

const ChatComposerPopupSlot: UiSlot<{ readonly sessionId?: SessionId }>; // autocomplete popup host inside .composer-shell

interface UiComposerDelivery {
  readonly messages: readonly UserMessage[]; // empty without new input, which advances the next queued group
  readonly steer: boolean;
}

const useComposerQueueDelivery: () => void; // in a non-draft session: delivers the held first message, then routes input through UiChatQueueService
const ChatInputNotificationSlot: UiSlot<{ readonly sessionId?: SessionId }>;

class UiComposerService {
  readonly hooks: UiComposerHooks;
  readonly draft: WritableComputedRef<readonly ContentBlock[]>; // current session draft content blocks
  readonly startingMessage: ComputedRef<UserMessage | undefined>; // first message of a draft session, held until its queue takes it
  readonly notice: ShallowRef<string>; // failure to start a draft session or blocked send
  readonly focusRequest: ShallowRef<{ readonly seq: number; readonly atEnd?: boolean } | undefined>; // pending focus request for mounted composer input
  readonly isFocused: ShallowRef<boolean>;
  readonly isEditingQueue: ShallowRef<boolean>;
  readonly attachmentStatus: ShallowRef<string>;
  readonly selection: ShallowRef<ComposerSelection | undefined>;
  readonly activePopup: ShallowRef<{ readonly id: string; readonly activeDescendant?: string } | undefined>;
  isInputInOptimisticWindow(id: MessageId): boolean; // whether this sent input is still within the optimistic send window
  markOptimisticStart(id: MessageId): void; // opens the optimistic send window for an input
  takeStartingMessage(): readonly UserMessage[] | undefined; // hands the held first turn's messages to the delivery that takes over
  requestFocus(options?: { atEnd?: boolean }): void; // asks the mounted composer to focus its input
  createDraftMessage(content?: readonly ContentBlock[]): UserMessage | undefined; // builds a timestamped UserMessage from draft or explicit content blocks
  send(messages?: readonly UserMessage[]): Promise<boolean>;
  steer(messages?: readonly UserMessage[]): Promise<boolean>;
}
```

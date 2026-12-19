```ts
// @harness/chat-composer/contract
const ComposerDraftRpcContract: {
  get: RpcEndpoint<void, readonly ContentBlock[]>; // reads current session draft
  set: RpcEndpoint<{ readonly blocks: readonly ContentBlock[] }, void>; // writes current session draft (empty array clears)
};

// @harness/chat-composer/setups
const useChatComposerDraftRpcHandlers: () => void; // registers session draft RPC server handlers

// @harness/chat-composer/ui
// Extensible: register composer submit hooks
interface UiComposerHooks {
  readonly validateSend: HookSlot<void, string | undefined | Promise<string | undefined>>; // optional pre-send guard; returning a non-empty message blocks send and displays notice
  readonly submitMessage: HookSlot<void>; // triggered after send, queue, or steer
  readonly deliver: HookSlot<UiComposerDelivery, Promise<void>>; // delivers submitted input; the terminal undrafts the session and holds the first message
}

interface UiComposerDelivery {
  readonly message?: UserMessage; // absent without new input, which advances the next queued group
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
  isInputInOptimisticWindow(id: MessageId): boolean; // whether this sent input is still within the optimistic send window
  markOptimisticStart(id: MessageId): void; // opens the optimistic send window for an input
  takeStartingMessage(): UserMessage | undefined; // hands the held first message to the delivery that takes over
  requestFocus(options?: { atEnd?: boolean }): void; // asks the mounted composer to focus its input
  send(content?: readonly ContentBlock[] | UserMessage): Promise<boolean>;
  steer(content?: readonly ContentBlock[] | UserMessage): Promise<boolean>;
}
```

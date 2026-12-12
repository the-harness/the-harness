```ts
// @harness/chat-composer/contract
const ComposerDraftRpcContract: {
  get: RpcEndpoint<void, readonly SerializedVariant[]>; // reads current session draft
  set: RpcEndpoint<{ readonly blocks: readonly SerializedVariant[] }, void>; // writes current session draft (empty array clears)
};

// @harness/chat-composer/setups
const useChatComposerDraftRpcHandlers: () => void; // registers session draft RPC server handlers

// @harness/chat-composer/ui
// Extensible: register composer submit hooks
interface UiComposerHooks {
  readonly submitMessage: HookSlot<void>; // triggered after send, queue, or steer
}

class UiComposerService {
  readonly hooks: UiComposerHooks;
  readonly draft: WritableComputedRef<readonly ContentBlock[]>; // current session draft content blocks
  send(content?: readonly ContentBlock[] | UserMessage): Promise<void>;
  steer(content?: readonly ContentBlock[] | UserMessage): Promise<void>;
}
```

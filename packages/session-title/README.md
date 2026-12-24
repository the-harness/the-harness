```ts
class SessionTitleService {
  constructor(); // Provided in the session Scope; aborts title generation when Scope disposes
  generateTitle(input: string | readonly ContentBlock[], options?: { readonly signal?: AbortSignal; readonly modelId?: ModelId }): void; // Writes rule-based placeholder if untitled and asynchronously generates title via LLM
  rename(title: string): void; // Manually rename and abort ongoing auto-generation
}

// @harness/session-title/setups
const useSessionTitleRpcHandlers: () => void;
const useSessionTitleFirstInputHook: () => void; // generates a title from the first user input batched into an untitled session

// @harness/session-title/types
const sessionTitleField: FieldKey<SessionDigest, string>;
class SessionTitleUsageSource extends ModelUsageSource {} // ModelUsageSource variant for title generation calls

// @harness/session-title/contract
const SessionTitleRpcContract: RpcContract<{
  rename: { id: SessionId; title: string } => void;
}>;

// @harness/session-title/ui
class UiSessionTitleService {
  title(id: SessionId): string; // Falls back to digest label, then "New conversation"
  rename(id: SessionId, title: string): Promise<void>; // Waits for session creation and calls SessionTitleRpcContract.rename
}
```

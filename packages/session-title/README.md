```ts
class SessionTitleService {
  constructor(); // Provided in the session Scope; aborts title generation when Scope disposes
  generateTitle(input: string | readonly ContentBlock[], options?: { readonly signal?: AbortSignal; readonly modelId?: ModelId }): void; // Writes rule-based placeholder if untitled and asynchronously generates title via LLM
  rename(title: string): void; // Manually rename and abort ongoing auto-generation
}

// @harness/session-title/types
const sessionTitleField: FieldKey<SessionDigest, string>;

// @harness/session-title/contract
const SessionTitleRpcContract: RpcContract<{
  rename: { id: SessionId; title: string } => void;
}>;
```

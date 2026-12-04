# @harness/remote-llm-bridge

```ts
export function createHostLlmBridgeTransport(harnessId: string): RootServerTransport;

export class RemoteHostLlmBridgeService {
  readonly providers: ComputedRef<readonly RemoteHostProviderSummary[]>;
  readonly revision: ComputedRef<string>;
  constructor(reverseTransport: Transport);
  refresh(): Promise<void>;
  setExecution(id: string, execution: RemoteExecutionTarget): Promise<void>;
}
```

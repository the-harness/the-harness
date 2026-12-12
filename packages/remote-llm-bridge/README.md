# @harness/remote-llm-bridge

```ts
export function createHostLlmBridgeTransport(harnessId: string): RootServerTransport;

export class RemoteHostLlmBridgeService {
  readonly providers: ComputedRef<readonly RemoteHostProviderSummary[]>;
  readonly revision: ComputedRef<string>;
  constructor(reverseTransport: TransportClient);
  refresh(): Promise<void>;
  setExecution(id: ModelProviderId, execution: RemoteExecutionTarget): Promise<void>;
}
```

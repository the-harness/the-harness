```ts
// @harness/harness-identity/types
export type HarnessId = Branded<"HarnessId">;

// @harness/harness-identity/contract
export const HarnessIdentityRpcContract: RpcContract<{
  get: RpcEndpoint<ZodVoid, ZodType<{ harnessId: string }>>;
}>;

// @harness/harness-identity
export class HarnessIdentityService {
  readonly id: HarnessId; // Persisted UUID loaded or generated in onServiceInit from SQLite table harness_identity
}

// @harness/harness-identity/setups
export function useHarnessIdentityRpcHandlers(): void; // Registers HarnessIdentityRpcContract handlers on RpcServerService
```

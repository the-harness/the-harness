# @harness/acp-server-cli

```ts
export interface AcpScopeOptions {
  readonly dbPath?: string;
  readonly deepSeekApiKey?: string;
}

export function createAcpScope(options?: AcpScopeOptions): Scope;
```

# @harness/scratch-workspace

```ts
export const SCRATCH_WORKSPACE_ID = "scratch";
export const SCRATCH_WORKSPACE_DIR: string;
export const SCRATCH_WORKSPACE_INSTRUCTIONS: string;

export class ScratchWorkspaceService {
  readonly dir: string;
  ensure(): Workspace; // Ensure shared scratch workspace directory and record exist
}

// @harness/scratch-workspace/contract
export const ScratchWorkspaceRpcContract: RpcContract<{
  ensure: RpcEndpoint<ZodVoid, ZodType<Workspace>>;
}>;

// @harness/scratch-workspace/ui
export class UiScratchWorkspaceService {
  ensure(): Promise<Workspace>; // Auto-created and activated on first launch when no workspace exists; also callable on demand
}
```

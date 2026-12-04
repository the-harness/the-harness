# @harness/scratch-workspace

```ts
export const SCRATCH_WORKSPACE_ID = "scratch";
export const SCRATCH_WORKSPACE_DIR: string;
export const SCRATCH_WORKSPACE_INSTRUCTIONS: string;

export class ScratchWorkspaceService {
  readonly dir: string;
  ensure(): Workspace; // 确保共享草稿工作区目录与记录存在
}

export function useScratchWorkspaceHandlers(): void;

// @harness/scratch-workspace/contract
export const ScratchWorkspaceRpcContract: RpcContract<{
  ensure: RpcEndpoint<ZodVoid, ZodType<Workspace>>;
}>;

// @harness/scratch-workspace/ui
export class UiScratchWorkspaceService {
  ensure(): Promise<Workspace>; // 首次启动无 workspace 时自动创建并激活，也可按需调用
}
```

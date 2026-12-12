```ts
class KimiPlanService {
  readonly active: ShallowRef<boolean>;
  readonly planId: ShallowRef<string | undefined>;
  readonly planFilePath: string | undefined;
  enter(): void;
  exit(): void;
  clear(): void;
  readPlanContent(): string;
  isPlanFile(targetPath: string): boolean;
  recordBatchMeta(batch: ContextBatch): void;
}

const useKimiPlanSlashCommand: () => void; // registers /plan command
const useKimiPlanStateSync: () => void; // registers Plan StateSync contract
const useKimiPlanRpc: () => void; // registers Plan RPC contract
const useExitPlanModeTool: () => void; // registers ExitPlanMode tool
const useKimiPlanAgentHooks: () => void; // attaches tool guard, reminder injection, and BatchMeta persistence
```

```ts
// @harness/kimi-plan/ui & ./workbench
class UiKimiPlanService {
  readonly currentSession: ComputedRef<UiKimiPlanSession | undefined>;
  forSession(sessionId: SessionId): UiKimiPlanSession | undefined;
}
const useKimiPlanComposerSlot: () => void; // registers Plan composer toggle badge
```

```ts
class DshPlanService {
  readonly active: SyncedValueHost<boolean>;
  readonly entered: ComputedRef<boolean>;
  setActive(active: boolean, options?: { readonly notify?: boolean }): void; // toggles Plan mode and optionally injects a switch notice
}

const useDshPlanSlashCommand: () => void; // registers /plan command
const useDshPlanStateSync: () => void; // registers Plan StateSync contract
const useDshPlanRpc: () => void; // registers Plan RPC contract
const useExitPlanModeTool: () => void; // registers exit_plan_mode tool
```

```ts
// @harness/dsh-plan/ui & ./workbench
class UiDshPlanService {
  readonly currentSession: ComputedRef<UiDshPlanSession | undefined>;
  forSession(sessionId: SessionId): UiDshPlanSession | undefined;
}
const useDshPlanComposerSlot: () => void; // registers Plan composer toggle badge
```

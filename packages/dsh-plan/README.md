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
class UiDshPlanService { // provided in chat scopes
  readonly active: ComputedRef<boolean | undefined>;
  setActive(active: boolean): Promise<void>;
}
const useDshPlanComposerSlot: () => void; // registers UiDshPlanService and Plan composer toggle badge in the current chat scope
```

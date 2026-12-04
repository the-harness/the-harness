```ts
class DshPlanService {
  readonly active: ShallowRef<boolean>;
  readonly entered: ShallowRef<boolean>;
  setActive(active: boolean, options?: { readonly notify?: boolean }): void; // 切换 Plan 模式并可选注入切换通知
}

function useDshPlan(): void; // 挂载 DSH Plan 服务、exit_plan_mode 工具与 /plan 命令
```

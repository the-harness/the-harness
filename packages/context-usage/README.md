```ts
// Extensible variants: context usage breakdown item
abstract class ContextUsageBreakdownItem extends ExtensibleVariants<{ readonly label?: never }> {
  readonly tokens: number;
  abstract readonly label: string;
}

class SystemContextBreakdownItem extends ContextUsageBreakdownItem {} // variant "core:context-usage:system"
class MessagesContextBreakdownItem extends ContextUsageBreakdownItem {} // variant "core:context-usage:messages"

interface ContextUsage {
  readonly total: number;
  readonly breakdown?: readonly ContextUsageBreakdownItem[];
}

// Extensible through effect-scoped context usage hooks.
interface ContextUsageHooks {
  readonly breakdown: HookSlot<readonly Message[], readonly ContextUsageBreakdownItem[]>; // classifies/filters messages and contributes custom breakdown items
}

class ContextUsageService {
  readonly hooks: ContextUsageHooks;
  readonly usage: SyncedValueHost<ContextUsage | null>; // reactive latest context usage
  refresh(messages?: readonly Message[]): void;
}

// @harness/context-usage/contract
const ContextUsageStateSyncContract: StateSyncContract<{ usage: StateSyncValueEndpoint<...> }>;

// @harness/context-usage/setups
const useContextUsage: () => void; // reactively refreshes ContextUsageService on context, model, and loop updates
const useContextUsageStateSyncHandlers: () => void; // registers ContextUsageStateSyncContract with StateSyncServerService

// @harness/context-usage/ui
class UiContextUsageService { // provided in non-draft chat scopes
  readonly usage: ComputedRef<ContextUsage | undefined>;
}

// @harness/context-usage/workbench
const useContextUsageSlot: () => void; // registers UiContextUsageService in non-draft chat scopes and ContextUsageSlot into ChatComposerToolbarRightSlot
```

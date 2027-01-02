```ts
// Extensible variants: context usage breakdown item
abstract class ContextUsageBreakdownItem extends ExtensibleVariants {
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
  readonly usage: SyncedValueHost<ContextUsage | null>; // usage of the latest request sent through ModelInput; null until one is sent
  record(messages: readonly Message[]): void; // measures total and breakdown of sent request messages
}

// @harness/context-usage/contract
const ContextUsageStateSyncContract: StateSyncContract<{ usage: StateSyncValueEndpoint<...> }>;

// @harness/context-usage/setups
const useContextUsage: () => void; // records the usage of each request built by ModelInput
const useContextUsageStateSyncHandlers: () => void; // registers ContextUsageStateSyncContract with StateSyncServerService

// @harness/context-usage/ui
class UiContextUsageService { // provided in non-draft chat scopes
  readonly usage: ComputedRef<ContextUsage | undefined>;
}

// @harness/context-usage/workbench
const useContextUsageSlot: () => void; // registers UiContextUsageService in non-draft chat scopes and ContextUsageSlot into ChatComposerToolbarRightSlot
```

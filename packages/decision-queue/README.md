```ts
// @harness/decision-queue
interface DecisionOption {
  readonly id: string;
  readonly label: string;
  readonly recommended?: boolean;
}

interface DecisionEvidence {
  readonly label: string;
  readonly urlOrPath: string;
}

interface DecisionResolution {
  readonly optionId: string;
  readonly note?: string;
  readonly resolvedAt: number;
}

interface DecisionItem {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly summary: string;
  readonly evidence?: readonly DecisionEvidence[];
  readonly options: readonly DecisionOption[];
  readonly replyToSessionId?: SessionId;
  readonly status: "pending" | "resolved";
  readonly createdAt: number;
  readonly resolution?: DecisionResolution;
}

class DecisionQueueService {
  readonly items: ComputedRef<readonly DecisionItem[]>; // All decisions ordered newest first
  readonly pendingItems: ComputedRef<readonly DecisionItem[]>; // Pending decisions ordered newest first
  readonly pendingCount: ComputedRef<number>;
  enqueue(input: DecisionEnqueueInput): DecisionItem; // Persists synchronously to SQLite and updates in-memory state
  resolve(id: string, resolution: DecisionResolveInput): DecisionItem; // Marks resolved, persists synchronously, and wakes replyToSessionId via SessionCommunication
  list(opts?: DecisionListOptions): readonly DecisionItem[];
  get(id: string): DecisionItem | undefined;
  flush(): Promise<void>;
}

// @harness/decision-queue/contract
const DecisionQueueStateSyncContract: StateSyncContract<{
  items: readonly DecisionItem[];
}>; // namespace "decisionQueue"

const DecisionQueueRpcContract: RpcContract<{
  enqueue: (input: DecisionEnqueueInput) => DecisionItem;
  resolve: (input: { readonly id: string; readonly optionId: string; readonly note?: string }) => DecisionItem;
  startOrchestrator: (input?: { readonly workspaceId?: WorkspaceId }) => OrchestratorResult;
  sendToOrchestrator: (input: { readonly prompt: string; readonly workspaceId?: WorkspaceId }) => OrchestratorResult;
}>; // namespace "decisionQueue"

// @harness/decision-queue/setups
const useDecisionQueueRootHandlers: Setup; // Registers DecisionQueueRpcContract and DecisionQueueStateSyncContract on root scope

// @harness/decision-queue/ptc
const useDecisionQueuePtcNamespace: Setup; // Registers DecisionQueue PTC namespace (enqueue, list) and builtin "decision-queue" skill

// @harness/decision-queue/ui
class UiDecisionQueueService {
  readonly items: ComputedRef<readonly DecisionItem[]>;
  readonly pendingItems: ComputedRef<readonly DecisionItem[]>;
  readonly resolvedItems: ComputedRef<readonly DecisionItem[]>;
  readonly pendingCount: ComputedRef<number>;
  readonly dialogOpen: Ref<boolean>;
  openDialog(): void;
  closeDialog(): void;
  toggleDialog(): void;
  resolve(id: string, optionId: string, note?: string): Promise<DecisionItem>;
  enqueue(input: DecisionEnqueueInput): Promise<DecisionItem>;
  startOrchestrator(workspaceId?: WorkspaceId): Promise<OrchestratorResult>;
  sendToOrchestrator(prompt: string, workspaceId?: WorkspaceId): Promise<OrchestratorResult>;
}
const FactoryDashboardDialog: Component; // Fullscreen VS Code-styled Factory Dashboard dialog

// @harness/decision-queue/workbench
const useDecisionQueueStatusBar: Setup; // Registers right-aligned Factory status bar item
const useDecisionQueueCommands: Setup; // Registers "factory.openDashboard" command in UiCommandsService
```

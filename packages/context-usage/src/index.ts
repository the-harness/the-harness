import { ContextSizeService } from "@harness/context-size";
import { inject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import { Message, SystemMessage, snapshotSystemPrompt } from "@harness/llm";
import { SyncedValueHost } from "@harness/state-sync";
import { onScopeDispose } from "reactivity";
import {
  ContextUsageBreakdownItem,
  MessagesContextBreakdownItem,
  SystemContextBreakdownItem,
  type ContextUsage,
} from "./variants.ts";

export * from "./variants.ts";

// Extensible through effect-scoped context usage hooks.
export interface ContextUsageHooks {
  readonly breakdown: HookSlot<readonly Message[], readonly ContextUsageBreakdownItem[]>;
}

export class ContextUsageService {
  readonly hooks: ContextUsageHooks = {
    breakdown: new HookSlot(),
  };

  private readonly contextSize = inject(ContextSizeService);

  private disposed = false;

  readonly usage = new SyncedValueHost<ContextUsage | null>(null);

  constructor() {
    onScopeDispose(() => {
      this.disposed = true;
    });
  }

  // Records the usage of a request that was just sent to the model.
  record(messages: readonly Message[]): void {
    if (this.disposed) return;
    const total = this.contextSize.contextSize(messages);
    const breakdown = this.buildBreakdown(messages);
    this.usage.value = total <= 0 && breakdown.length === 0 ? null : { total, breakdown };
  }

  private buildBreakdown(messages: readonly Message[]): readonly ContextUsageBreakdownItem[] {
    return this.hooks.breakdown.run(messages, (remaining) => this.defaultBreakdown(remaining));
  }

  private defaultBreakdown(messages: readonly Message[]): readonly ContextUsageBreakdownItem[] {
    const totals = new Map<
      typeof SystemContextBreakdownItem | typeof MessagesContextBreakdownItem,
      number
    >();
    const add = (
      ctor: typeof SystemContextBreakdownItem | typeof MessagesContextBreakdownItem,
      tokens: number,
    ) => {
      if (tokens <= 0) return;
      totals.set(ctor, (totals.get(ctor) ?? 0) + tokens);
    };

    const systemMessages: SystemMessage[] = [];
    for (const msg of messages) {
      if (msg instanceof SystemMessage) systemMessages.push(msg);
    }
    const activeSystemSet = new Set<Message>(snapshotSystemPrompt(systemMessages));

    for (const msg of messages) {
      if (msg instanceof SystemMessage) {
        if (!activeSystemSet.has(msg)) continue;
        add(SystemContextBreakdownItem, this.contextSize.sizeOf(msg));
      } else {
        add(MessagesContextBreakdownItem, this.contextSize.sizeOf(msg));
      }
    }

    return [...totals.entries()].map(([ctor, tokens]) => ctor.create({ tokens }));
  }
}

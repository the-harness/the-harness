import { AgentLoop, ConstructContext, isInFlightDraft } from "@harness/agent-loop";
import { Context } from "@harness/context";
import { ContextSizeService } from "@harness/context-size";
import { inject, optionalInject } from "@harness/di";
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

  readonly #context = inject(Context);
  readonly #contextSize = inject(ContextSizeService);
  readonly #loop = optionalInject(AgentLoop);

  #generation = 0;
  #disposed = false;
  #lastProjected: readonly Message[] | undefined;
  #lastLength = 0;
  #lastHead: Context["head"] | undefined;

  readonly usage = new SyncedValueHost<ContextUsage | null>(null);

  constructor() {
    onScopeDispose(() => {
      this.#disposed = true;
    });
  }

  refresh(messages?: readonly Message[]): void {
    const currentLength = this.#context.length;
    const currentHead = this.#context.head;

    if (messages !== undefined) {
      this.#lastLength = currentLength;
      this.#lastHead = currentHead;
      const pendingSet = new Set(
        this.#context.pending.filter((message) => !isInFlightDraft(message)),
      );
      this.#lastProjected =
        pendingSet.size > 0 ? messages.filter((msg) => !pendingSet.has(msg)) : messages;
      this.#generation += 1;
      this.#apply(messages);
      return;
    }

    if (currentLength !== this.#lastLength || currentHead !== this.#lastHead) {
      this.#lastProjected = undefined;
    }
    this.#lastLength = currentLength;
    this.#lastHead = currentHead;

    if (this.#lastProjected !== undefined) {
      const projected = new Set(this.#lastProjected);
      this.#generation += 1;
      this.#apply([
        ...this.#lastProjected,
        ...this.#context.pending.filter((message) => !projected.has(message)),
      ]);
      return;
    }

    if (currentLength === 0 && this.#context.pending.length === 0) {
      this.#generation += 1;
      this.usage.value = null;
      return;
    }

    const currentGen = ++this.#generation;
    void (async () => {
      const committed = await this.#reconstructCommitted(currentGen);
      if (committed === undefined || this.#disposed || currentGen !== this.#generation) return;
      this.#lastProjected = committed;
      this.#lastLength = this.#context.length;
      this.#lastHead = this.#context.head;
      this.#apply([...committed, ...this.#context.pending]);
    })();
  }

  async #reconstructCommitted(generation: number): Promise<readonly Message[] | undefined> {
    if (this.#loop !== undefined) {
      const constructContext = new ConstructContext();
      const controller = new AbortController();
      const handleEntry = await this.#loop.hooks.constructMessages.run(
        { context: constructContext, signal: controller.signal, readOnly: true },
        async ({ context }) =>
          (entry) =>
            context.prepend([entry.message]),
      );
      if (this.#disposed || generation !== this.#generation) return undefined;
      for await (const entry of this.#context.readBackward()) {
        if (this.#disposed || generation !== this.#generation) return undefined;
        await handleEntry(entry);
        if (constructContext.done) break;
      }
      if (this.#disposed || generation !== this.#generation) return undefined;
      return constructContext.toMessages();
    }

    const committed: Message[] = [];
    for await (const entry of this.#context.readBackward()) {
      if (this.#disposed || generation !== this.#generation) return undefined;
      committed.push(entry.message);
    }
    if (this.#disposed || generation !== this.#generation) return undefined;
    committed.reverse();
    return committed;
  }

  #apply(messages: readonly Message[]): void {
    const total = this.#contextSize.contextSize(messages);
    const breakdown = this.#buildBreakdown(messages);
    this.usage.value = total <= 0 && breakdown.length === 0 ? null : { total, breakdown };
  }

  #buildBreakdown(messages: readonly Message[]): readonly ContextUsageBreakdownItem[] {
    return this.hooks.breakdown.run(messages, (remaining) => this.#defaultBreakdown(remaining));
  }

  #defaultBreakdown(messages: readonly Message[]): readonly ContextUsageBreakdownItem[] {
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
        add(SystemContextBreakdownItem, this.#contextSize.sizeOf(msg));
      } else {
        add(MessagesContextBreakdownItem, this.#contextSize.sizeOf(msg));
      }
    }

    return [...totals.entries()].map(([ctor, tokens]) => ctor.create({ tokens }));
  }
}

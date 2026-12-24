import { Context } from "@harness/context";
import { ContextSizeService, MeasuredContextField } from "@harness/context-size";
import { ContextUsageService } from "@harness/context-usage";
import { inject, onServiceInit, optionalInject } from "@harness/di";
import {
  AbortedErrorInfo,
  AssistantMessage,
  MessageMeta,
  type Message,
} from "@harness/llm";
import { SyncedValueHost } from "@harness/state-sync";
import { onScopeDispose, watch } from "reactivity";
import {
  CompactionNoticeMessage,
  type CompactionLiveStatus,
  type CompactionReason,
} from "./variants.ts";

export * from "./variants.ts";

export interface CompactionNoticeInput {
  readonly summary?: string;
  readonly tokensBefore?: number;
  readonly tokensAfter?: number;
  readonly activeMessages?: readonly Message[];
}

export interface CompactionNoticeOutcome<T> {
  readonly value: T;
  readonly notice?: CompactionNoticeInput;
}

function isAbortLike(error: unknown): boolean {
  if (error instanceof AbortedErrorInfo) return true;
  if (typeof DOMException !== "undefined" && error instanceof DOMException) {
    return error.name === "AbortError";
  }
  return error instanceof Error && error.name === "AbortError";
}

function stripMeasuredContext(messages: readonly Message[]): Message[] {
  return messages.map((msg) => {
    if (!(msg instanceof AssistantMessage) || !msg.meta.has(MeasuredContextField)) {
      return msg;
    }
    const meta = new MessageMeta(msg.meta);
    meta.delete(MeasuredContextField);
    return AssistantMessage.create({
      id: msg.id,
      provider: msg.provider,
      model: msg.model,
      content: msg.content,
      meta,
    });
  });
}

export class CompactionNoticeService {
  private readonly context = inject(Context);
  private readonly contextSize = optionalInject(ContextSizeService);
  private readonly contextUsage = optionalInject(ContextUsageService);

  private activeOp = 0;
  private disposed = false;

  readonly status = new SyncedValueHost<CompactionLiveStatus | null>(null);

  constructor() {
    onServiceInit(() => {
      watch(
        () => this.context.length,
        (next, prev) => {
          if (prev !== undefined && next !== prev && this.status.value?.state === "failed") {
            this.status.value = null;
          }
        },
        { flush: "sync" },
      );
      watch(
        () => this.context.pending.length,
        () => {
          if (this.disposed || this.context.pending.length === 0) return;
          const hasTurnInput = this.context.pending.some(
            (message) => !(message instanceof CompactionNoticeMessage) && message.triggersStep,
          );
          if (hasTurnInput) return;
          const notices: CompactionNoticeMessage[] = [];
          for (let i = this.context.pending.length - 1; i >= 0; i -= 1) {
            const item = this.context.pending[i];
            if (item instanceof CompactionNoticeMessage) {
              notices.unshift(item);
              this.context.pending.splice(i, 1);
            }
          }
          if (notices.length > 0) {
            this.context.commit(notices);
          }
        },
        { flush: "sync" },
      );
    });
    onScopeDispose(() => {
      this.disposed = true;
    });
  }

  clearFailure(): void {
    if (!this.disposed && this.status.value?.state === "failed") {
      this.status.value = null;
    }
  }

  async run<T>(
    reason: CompactionReason | undefined,
    task: () => Promise<CompactionNoticeOutcome<T>>,
  ): Promise<T> {
    const resolvedReason: CompactionReason = reason ?? "threshold";
    const startedAt = Date.now();
    const token = ++this.activeOp;
    if (!this.disposed) {
      this.status.value = { state: "running", reason: resolvedReason, startedAt };
    }
    try {
      const { value, notice } = await task();
      if (!this.disposed) {
        if (this.activeOp === token) {
          this.status.value = null;
        }
        if (notice !== undefined) {
          const stripped =
            notice.activeMessages !== undefined
              ? stripMeasuredContext(notice.activeMessages)
              : undefined;
          const tokensAfter =
            notice.tokensAfter ??
            (stripped !== undefined ? this.contextSize?.contextSize(stripped) : undefined);
          const trimmedSummary = notice.summary?.trim() || undefined;
          const entry = CompactionNoticeMessage.create({
            reason: resolvedReason,
            summary: trimmedSummary,
            tokensBefore: notice.tokensBefore,
            tokensAfter,
            durationMs: Date.now() - startedAt,
          });
          const hasPendingTurnInput = this.context.pending.some(
            (message) =>
              !(message instanceof CompactionNoticeMessage) && message.triggersStep,
          );
          if (hasPendingTurnInput) {
            this.context.pending.push(entry);
          } else {
            this.context.commit([entry]);
          }
          if (stripped !== undefined) {
            this.contextUsage?.refresh(stripped);
          }
        }
      }
      return value;
    } catch (error) {
      if (!this.disposed && this.activeOp === token) {
        this.status.value = isAbortLike(error)
          ? null
          : {
              state: "failed",
              reason: resolvedReason,
              message: error instanceof Error ? error.message : String(error),
            };
      }
      throw error;
    }
  }
}

export function runWithCompactionNotice<T>(
  service: CompactionNoticeService | undefined,
  reason: CompactionReason | undefined,
  task: () => Promise<CompactionNoticeOutcome<T>>,
): Promise<T> {
  return service ? service.run(reason, task) : task().then((outcome) => outcome.value);
}

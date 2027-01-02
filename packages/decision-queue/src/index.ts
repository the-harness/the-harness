import { brand } from "@harness/brand";
import { inject, onServiceInit, optionalInject } from "@harness/di";
import { TextBlock, UserMessage } from "@harness/llm";
import { SessionCommunication } from "@harness/session-communication";
import type { SessionId } from "@harness/session-manager/types";
import { SqliteService } from "@harness/sqlite";
import { computed, shallowReactive, type ComputedRef } from "reactivity";
import { decisionItemsTable } from "./schema.ts";
import type {
  DecisionEnqueueInput,
  DecisionEvidence,
  DecisionItem,
  DecisionListOptions,
  DecisionOption,
  DecisionResolution,
  DecisionResolveInput,
  DecisionStatus,
} from "./types.ts";

export { decisionItemsTable } from "./schema.ts";
export * from "./types.ts";

interface DecisionItemRow {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly summary: string;
  readonly evidence_json: string | null;
  readonly options_json: string;
  readonly reply_to_session_id: string | null;
  readonly status: string;
  readonly created_at: number;
  readonly resolution_json: string | null;
}

function parseJson<T>(raw: string | null): T | undefined {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

function rowToItem(row: DecisionItemRow): DecisionItem | undefined {
  const options = parseJson<readonly DecisionOption[]>(row.options_json);
  if (!options || options.length === 0) return undefined;
  const evidence = parseJson<readonly DecisionEvidence[]>(row.evidence_json);
  const resolution = parseJson<DecisionResolution>(row.resolution_json);
  const status: DecisionStatus = row.status === "resolved" ? "resolved" : "pending";
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    summary: row.summary,
    ...(evidence && evidence.length > 0 ? { evidence } : {}),
    options,
    ...(row.reply_to_session_id
      ? { replyToSessionId: brand<SessionId>(row.reply_to_session_id) }
      : {}),
    status,
    createdAt: row.created_at,
    ...(resolution ? { resolution } : {}),
  };
}

export class DecisionQueueService {
  private readonly sqlite = inject(SqliteService);
  private readonly communication = optionalInject(SessionCommunication);
  private readonly itemsMap = shallowReactive(new Map<string, DecisionItem>());

  readonly items: ComputedRef<readonly DecisionItem[]>;
  readonly pendingItems: ComputedRef<readonly DecisionItem[]>;
  readonly pendingCount: ComputedRef<number>;

  constructor() {
    this.items = computed(() =>
      Array.from(this.itemsMap.values()).sort((a, b) => b.createdAt - a.createdAt),
    );
    this.pendingItems = computed(() =>
      this.items.value.filter((item) => item.status === "pending"),
    );
    this.pendingCount = computed(() => this.pendingItems.value.length);

    onServiceInit(async () => {
      await this.sqlite.ensureTable(decisionItemsTable);
      const rows = await this.sqlite.read<DecisionItemRow>(
        `SELECT id, kind, title, summary, evidence_json, options_json, reply_to_session_id, status, created_at, resolution_json
         FROM decision_items
         ORDER BY created_at DESC`,
      );
      for (const row of rows) {
        const item = rowToItem(row);
        if (item) {
          this.itemsMap.set(item.id, item);
        }
      }
    });
  }

  enqueue(input: DecisionEnqueueInput): DecisionItem {
    const kind = input.kind.trim();
    const title = input.title.trim();
    const summary = input.summary.trim();
    if (!kind) throw new Error("Decision kind must be non-empty");
    if (!title) throw new Error("Decision title must be non-empty");
    if (!summary) throw new Error("Decision summary must be non-empty");
    if (!input.options || input.options.length === 0) {
      throw new Error("Decision must have at least one option");
    }

    const seenOptionIds = new Set<string>();
    const options: DecisionOption[] = [];
    for (const opt of input.options) {
      const id = opt.id.trim();
      const label = opt.label.trim();
      if (!id || !label) throw new Error("Each decision option requires a non-empty id and label");
      if (seenOptionIds.has(id)) throw new Error(`Duplicate decision option id '${id}'`);
      seenOptionIds.add(id);
      options.push({
        id,
        label,
        ...(opt.recommended ? { recommended: true } : {}),
      });
    }

    const evidence = input.evidence
      ?.map((e) => ({ label: e.label.trim(), urlOrPath: e.urlOrPath.trim() }))
      .filter((e) => e.label.length > 0 && e.urlOrPath.length > 0);

    const item: DecisionItem = {
      id: crypto.randomUUID(),
      kind,
      title,
      summary,
      ...(evidence && evidence.length > 0 ? { evidence } : {}),
      options,
      ...(input.replyToSessionId ? { replyToSessionId: input.replyToSessionId } : {}),
      status: "pending",
      createdAt: Date.now(),
    };

    this.sqlite.write(
      `INSERT INTO decision_items (
        id, kind, title, summary, evidence_json, options_json, reply_to_session_id, status, created_at, resolution_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      item.id,
      item.kind,
      item.title,
      item.summary,
      item.evidence ? JSON.stringify(item.evidence) : null,
      JSON.stringify(item.options),
      item.replyToSessionId ?? null,
      item.status,
      item.createdAt,
      null,
    );

    this.itemsMap.set(item.id, item);
    return item;
  }

  resolve(id: string, input: DecisionResolveInput): DecisionItem {
    const existing = this.itemsMap.get(id);
    if (!existing) {
      throw new Error(`Decision '${id}' not found`);
    }
    if (existing.status === "resolved") {
      throw new Error(`Decision '${id}' is already resolved`);
    }

    const selectedOption = existing.options.find((opt) => opt.id === input.optionId);
    if (!selectedOption) {
      throw new Error(`Option '${input.optionId}' is not valid for decision '${id}'`);
    }

    const trimmedNote = input.note?.trim();
    const resolution: DecisionResolution = {
      optionId: selectedOption.id,
      ...(trimmedNote ? { note: trimmedNote } : {}),
      resolvedAt: Date.now(),
    };

    const updated: DecisionItem = {
      ...existing,
      status: "resolved",
      resolution,
    };

    this.sqlite.write(
      `UPDATE decision_items SET status = ?, resolution_json = ? WHERE id = ?`,
      updated.status,
      JSON.stringify(resolution),
      updated.id,
    );

    this.itemsMap.set(updated.id, updated);

    if (updated.replyToSessionId && this.communication) {
      const payload = {
        type: "decision_resolved",
        decisionId: updated.id,
        kind: updated.kind,
        title: updated.title,
        optionId: resolution.optionId,
        optionLabel: selectedOption.label,
        ...(resolution.note !== undefined ? { note: resolution.note } : {}),
        resolvedAt: resolution.resolvedAt,
      };
      void this.communication
        .send(updated.replyToSessionId, [
          UserMessage.create({
            content: [TextBlock.create({ text: JSON.stringify(payload, null, 2) })],
          }),
        ])
        .catch((error: unknown) => {
          console.error(
            `Failed to notify session '${updated.replyToSessionId}' for resolved decision '${updated.id}':`,
            error,
          );
        });
    }

    return updated;
  }

  list(opts?: DecisionListOptions): readonly DecisionItem[] {
    if (!opts?.status) return this.items.value;
    return this.items.value.filter((item) => item.status === opts.status);
  }

  get(id: string): DecisionItem | undefined {
    return this.itemsMap.get(id);
  }

  flush(): Promise<void> {
    return this.sqlite.flush();
  }
}

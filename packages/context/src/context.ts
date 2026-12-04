import { inject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import {
  LinkedTree,
  type LinkedTreeCodec,
  type TreeBranch,
  type TreeNode,
} from "@harness/linked-tree";
import { Message } from "@harness/llm";
import {
  deserializeValue,
  ExtensibleFields,
  serializeValue,
  type SerializedVariant,
} from "@harness/variants";
import { effectScope, shallowReactive, watch, watchEffect } from "reactivity";

export class BatchMeta extends ExtensibleFields {}

export interface ContextBatch {
  readonly index: number;
  readonly messages: readonly Message[];
  readonly meta: BatchMeta;
}

interface BatchPayload {
  readonly messages: readonly Message[];
  readonly meta: Record<string, unknown>;
}

const contextCodec: LinkedTreeCodec<BatchPayload, readonly Message[]> = {
  serializeValue: (value) =>
    JSON.stringify({
      messages: value.messages.map((msg) => Message.serialize(msg)),
      meta: value.meta,
    }),
  deserializeValue: (raw) => {
    const parsed = JSON.parse(raw) as {
      readonly messages?: readonly SerializedVariant[];
      readonly meta?: Record<string, unknown>;
    };
    return {
      messages: (parsed.messages ?? []).map((item) => Message.deserialize(item)),
      meta: parsed.meta ?? {},
    };
  },
  serializeState: (state) => JSON.stringify(state.map((msg) => Message.serialize(msg))),
  deserializeState: (raw) => {
    if (raw === "") return [];
    const parsed = JSON.parse(raw) as readonly SerializedVariant[];
    return parsed.map((item) => Message.deserialize(item));
  },
};

type ContextDataTree = LinkedTree<BatchPayload, readonly Message[]>;

export interface ContextHooks {
  readonly batch: HookSlot<readonly Message[], ContextBatch>;
}

export interface ContextCursor {
  readonly batchIndex: number;
  readonly messageCount?: number;
  readonly nextMessageId?: string;
}

export interface ContextForkOptions {
  readonly id?: string;
  readonly at?: ContextCursor;
}

export interface ContextOptions {
  readonly id?: string;
  readonly initialPending?: readonly Message[];
}

export interface ContextReadOptions {
  readonly before?: number;
}

export class Context {
  readonly id: string;
  readonly hooks: ContextHooks = {
    batch: new HookSlot<readonly Message[], ContextBatch>(),
  };
  readonly pending = shallowReactive<Message[]>([]);

  private readonly branch: TreeBranch<BatchPayload, readonly Message[]>;
  private readonly scope = effectScope();
  private readonly batchMetadata = new WeakMap<BatchPayload, BatchMeta>();
  private readonly batchNodeIds = new WeakMap<ContextBatch, string>();

  constructor(options: ContextOptions = {}) {
    this.id = options.id ?? crypto.randomUUID();

    if (options.initialPending && options.initialPending.length > 0) {
      this.pending.push(...options.initialPending);
    }

    const tree = inject<ContextDataTree>(LinkedTree);
    this.branch = tree.branch(this.id, {
      state: [...this.pending],
      codec: contextCodec,
    });

    if (this.pending.length === 0 && this.branch.state.length > 0) {
      this.pending.push(...this.branch.state);
    }

    let initialized = false;
    watchEffect(
      () => {
        for (let i = 0; i < this.pending.length; i++) {
          void this.pending[i];
        }
        if (!initialized) {
          initialized = true;
          return;
        }
        this.branch.setState([...this.pending]);
      },
      { flush: "sync" },
    );
  }

  get batchCount(): number {
    return this.branch.head !== null ? this.branch.head.index + 1 : 0;
  }

  batch(): ContextBatch {
    const claimed = this.pending.splice(0);
    let active = true;
    try {
      return this.hooks.batch.run(claimed, (messages) => {
        if (!active) throw new Error("Context batch can only commit during its hook call");
        const batchMessages = [...messages];
        const node = this.branch.append(
          { messages: batchMessages, meta: {} },
          [...this.pending],
        );
        const batch: ContextBatch = {
          index: node.index,
          messages: [...batchMessages],
          meta: this.metaFor(node),
        };
        this.batchNodeIds.set(batch, node.id);
        return batch;
      });
    } finally {
      active = false;
    }
  }

  unbatch(expectedBatch?: ContextBatch): void {
    const current = this.branch.head;
    if (
      expectedBatch !== undefined &&
      (current === null || this.batchNodeIds.get(expectedBatch) !== current.id)
    ) {
      return;
    }
    if (current === null) {
      throw new Error("no committed batch to unbatch");
    }
    this.pending.unshift(...current.value.messages);
    this.branch.rewind([...this.pending]);
  }

  async *readBackward(options?: ContextReadOptions): AsyncIterable<ContextBatch> {
    for await (const page of this.branch.readBackward(options)) {
      for (const node of page) {
        yield {
          index: node.index,
          messages: [...node.value.messages],
          meta: this.metaFor(node),
        };
      }
    }
  }

  private metaFor(node: TreeNode<BatchPayload>): BatchMeta {
    const cached = this.batchMetadata.get(node.value);
    if (cached) return cached;
    const meta = BatchMeta.deserialize(node.value.meta, deserializeValue);
    this.batchMetadata.set(node.value, meta);
    this.scope.run(() => {
      watch(
        () => BatchMeta.serialize(meta, serializeValue),
        (fields) => {
          const payload = { ...node.value, meta: fields };
          this.branch.updateNode(node, payload);
          this.batchMetadata.set(payload, meta);
        },
        { flush: "sync" },
      );
    });
    return meta;
  }

  async fork(options: ContextForkOptions = {}): Promise<ContextOptions> {
    this.assertActive();
    const id = options.id ?? crypto.randomUUID();
    const at = options.at;
    if (at === undefined) {
      this.branch.fork(id, { state: [...this.pending] });
      return { id };
    }

    const { batchIndex, messageCount, nextMessageId } = at;
    const batchCount = this.batchCount;
    if (batchIndex === batchCount) {
      const count = Math.max(0, Math.min(messageCount ?? this.pending.length, this.pending.length));
      checkCursorMessage(nextMessageId, this.pending[count]?.id);
      this.branch.fork(id, { state: this.pending.slice(0, count) });
      return { id };
    }
    if (!Number.isInteger(batchIndex) || batchIndex < 0 || batchIndex > batchCount) {
      throw new RangeError(`batchIndex ${batchIndex} is out of range [0, ${batchCount}]`);
    }

    let targetNode: TreeNode<BatchPayload> | undefined;
    for await (const page of this.branch.readBackward({ before: batchIndex + 1 })) {
      const candidate = page[0];
      if (candidate?.index === batchIndex) {
        targetNode = candidate;
      }
      break;
    }
    if (targetNode === undefined) {
      throw new RangeError(`batchIndex ${batchIndex} not found`);
    }

    const count =
      messageCount === undefined
        ? targetNode.value.messages.length
        : Math.max(0, Math.min(messageCount, targetNode.value.messages.length));
    checkCursorMessage(nextMessageId, targetNode.value.messages[count]?.id);

    const atBatchEnd = count !== 0 && count === targetNode.value.messages.length;
    const head = atBatchEnd ? targetNode : await targetNode.parent();
    this.assertActive();
    const forked = this.branch.fork(id, { at: head, state: [] });
    if (count !== 0 && !atBatchEnd) {
      forked.append(
        {
          messages: targetNode.value.messages.slice(0, count),
          meta: {},
        },
        [],
      );
    }
    return { id };
  }

  private assertActive(): void {
    if (!this.scope.active) throw new Error(`Context "${this.id}" is disposed`);
  }
}

function checkCursorMessage(expected: string | undefined, actual: unknown): void {
  if (expected !== undefined && expected !== actual) {
    throw new RangeError("The message at the context cursor changed.");
  }
}

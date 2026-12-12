import { CurrentScope, inject, onServiceInit, optionalInject } from "@harness/di";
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
import { effectScope, shallowReactive, shallowRef, watch } from "reactivity";

export class BatchMeta extends ExtensibleFields {}

export interface ContextBatch {
  readonly index: number;
  readonly messages: readonly Message[];
  readonly meta: BatchMeta;
}

export interface PendingBatch extends ContextBatch {
  readonly messages: Message[];
}

interface BatchPayload {
  readonly messages: readonly Message[];
  readonly meta: Record<string, unknown>;
}

function serializePayload(value: BatchPayload): string {
  return JSON.stringify({
    messages: value.messages.map((msg) => Message.serialize(msg)),
    meta: value.meta,
  });
}

function deserializePayload(raw: string): BatchPayload {
  if (raw === "") return { messages: [], meta: {} };
  const parsed = JSON.parse(raw) as {
    readonly messages?: readonly SerializedVariant[];
    readonly meta?: Record<string, unknown>;
  };
  return {
    messages: (parsed.messages ?? []).map((item) => Message.deserialize(item)),
    meta: parsed.meta ?? {},
  };
}

const contextCodec: LinkedTreeCodec<BatchPayload, BatchPayload> = {
  serializeValue: serializePayload,
  deserializeValue: deserializePayload,
  serializeState: serializePayload,
  deserializeState: deserializePayload,
};

type ContextDataTree = LinkedTree<BatchPayload, BatchPayload>;

export interface ContextHooks {
  readonly batch: HookSlot<readonly Message[], ContextBatch>;
}

export interface ContextCursor {
  readonly batchIndex: number;
  readonly messageCount?: number;
  readonly nextMessageId?: string;
}

export interface ContextReadOptions {
  readonly before?: number;
}

export class Context {
  readonly id: string;
  readonly hooks: ContextHooks = {
    batch: new HookSlot(),
  };
  private readonly _pendingMessages = shallowReactive<Message[]>([]);
  private readonly _pendingMeta = shallowRef(new BatchMeta());
  readonly pending: PendingBatch;
  private _branch?: TreeBranch<BatchPayload, BatchPayload>;
  private readonly scope = effectScope();
  private readonly batchMetadata = new WeakMap<BatchPayload, BatchMeta>();

  private get branch(): TreeBranch<BatchPayload, BatchPayload> {
    if (!this._branch) throw new Error("Context is not initialized yet.");
    return this._branch;
  }

  constructor() {
    this.id = optionalInject(CurrentScope)?.id ?? crypto.randomUUID();
    const self = this;
    this.pending = {
      get index() {
        return self.branch.head !== null ? self.branch.head.index + 1 : 0;
      },
      messages: this._pendingMessages,
      get meta() {
        return self._pendingMeta.value;
      },
    };

    const tree = inject<ContextDataTree>(LinkedTree);
    onServiceInit(async () => {
      const branch = await tree.branch(this.id, {
        state: this.pendingState(),
        codec: contextCodec,
      });
      this._branch = branch;

      if (branch.state.messages.length > 0) {
        this._pendingMessages.push(...branch.state.messages);
      }
      if (Object.keys(branch.state.meta).length > 0) {
        const currentMeta = BatchMeta.serialize(this._pendingMeta.value, serializeValue);
        this._pendingMeta.value = BatchMeta.deserialize(
          { ...branch.state.meta, ...currentMeta },
          deserializeValue,
        );
      }

      // Watches the persisted form, so metadata edited in place is saved and no-op changes are not.
      watch(
        () => contextCodec.serializeState(this.pendingState()),
        () => branch.setState(this.pendingState()),
        { flush: "sync" },
      );
    });
  }

  private pendingState(): BatchPayload {
    return {
      messages: [...this._pendingMessages],
      meta: BatchMeta.serialize(this._pendingMeta.value, serializeValue),
    };
  }

  batch(): ContextBatch {
    const claimed = this._pendingMessages.splice(0);
    const claimedMeta = BatchMeta.serialize(this._pendingMeta.value, serializeValue);
    this._pendingMeta.value = new BatchMeta();
    let active = true;
    try {
      return this.hooks.batch.run(claimed, (messages) => {
        if (!active) throw new Error("Context batch can only commit during its hook call");
        const batchMessages = [...messages];
        const node = this.branch.append(
          { messages: batchMessages, meta: claimedMeta },
          this.pendingState(),
        );
        const batch: ContextBatch = {
          index: node.index,
          messages: batchMessages,
          meta: this.metaFor(node),
        };
        return batch;
      });
    } finally {
      active = false;
    }
  }

  async unbatch(): Promise<void> {
    const current = this.branch.head;
    if (current === null) {
      throw new Error("no committed batch to unbatch");
    }
    this._pendingMessages.unshift(...current.value.messages);
    const mergedMeta = {
      ...current.value.meta,
      ...BatchMeta.serialize(this._pendingMeta.value, serializeValue),
    };
    this._pendingMeta.value = BatchMeta.deserialize(mergedMeta, deserializeValue);
    await this.branch.rewind({
      messages: [...this._pendingMessages],
      meta: mergedMeta,
    });
  }

  async *readBackward(options?: ContextReadOptions): AsyncIterable<ContextBatch> {
    for await (const page of this.branch.readBackward(options)) {
      for (const node of page) {
        yield {
          index: node.index,
          messages: node.value.messages,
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
          void this.branch.updateNode(node, payload);
          this.batchMetadata.set(payload, meta);
        },
        { flush: "sync" },
      );
    });
    return meta;
  }

  async clone(at?: ContextCursor, id: string = crypto.randomUUID()): Promise<string> {
    this.assertActive();
    const emptyState: BatchPayload = { messages: [], meta: {} };
    if (at === undefined) {
      await this.branch.fork(id, {
        state: this.pendingState(),
      });
      return id;
    }

    const { batchIndex, messageCount, nextMessageId } = at;
    const batchCount = this.pending.index;
    if (batchIndex === batchCount) {
      const count = Math.max(
        0,
        Math.min(messageCount ?? this._pendingMessages.length, this._pendingMessages.length),
      );
      checkCursorMessage(nextMessageId, this._pendingMessages[count]?.id);
      const meta =
        count === this._pendingMessages.length
          ? BatchMeta.serialize(this._pendingMeta.value, serializeValue)
          : {};
      await this.branch.fork(id, {
        state: { messages: this._pendingMessages.slice(0, count), meta },
      });
      return id;
    }
    if (!Number.isInteger(batchIndex) || batchIndex < 0 || batchIndex > batchCount) {
      throw new RangeError(`batchIndex ${batchIndex} is out of range [0, ${batchCount}]`);
    }

    let target: TreeNode<BatchPayload> | undefined;
    let parent: TreeNode<BatchPayload> | null = null;
    for await (const page of this.branch.readBackward({ before: batchIndex + 1 })) {
      for (const node of page) {
        if (node.index === batchIndex) {
          target = node;
        } else if (node.index === batchIndex - 1) {
          parent = node;
          break;
        }
      }
      if (target !== undefined && (batchIndex === 0 || parent !== null)) break;
    }
    this.assertActive();
    if (target === undefined) {
      throw new RangeError(`batchIndex ${batchIndex} not found`);
    }

    const messages = target.value.messages;
    const count =
      messageCount === undefined ? messages.length : Math.max(0, Math.min(messageCount, messages.length));
    checkCursorMessage(nextMessageId, messages[count]?.id);

    if (count === messages.length && count !== 0) {
      await this.branch.fork(id, { at: target, state: emptyState });
    } else {
      const cloned = await this.branch.fork(id, { at: parent, state: emptyState });
      if (count !== 0) {
        cloned.append({ messages: messages.slice(0, count), meta: {} }, emptyState);
      }
    }
    return id;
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

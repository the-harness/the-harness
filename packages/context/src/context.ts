import { CurrentScope, inject, onServiceInit, optionalInject } from "@harness/di";
import { LinkedTree, type TreeBranch, type TreeNode } from "@harness/linked-tree";
import { Message, type MessageId } from "@harness/llm";
import {
  deserializeValue,
  ExtensibleFields,
  serializeValue,
  type SerializedVariant,
} from "@harness/variants";
import { onScopeDispose, shallowReactive, shallowRef, watch } from "reactivity";

// Extensible timeline state fields persisted via reverse undo deltas on committed messages.
export class ContextState extends ExtensibleFields {}

export interface ContextEntry {
  readonly index: number;
  readonly message: Message;
}

export interface ContextReadOptions {
  readonly before?: number;
}

type State = Record<string, unknown>;
// null marks a key that did not exist before the change; { v } preserves explicit null values.
type StateUndo = Record<string, { readonly v: unknown } | null>;

interface NodeValue {
  readonly message: SerializedVariant;
  readonly stateUndo?: StateUndo;
}

interface BranchState {
  readonly pending: readonly SerializedVariant[];
  readonly state: State;
  readonly pendingUndo?: StateUndo;
}

type Node = TreeNode<NodeValue>;
type Branch = TreeBranch<NodeValue, BranchState>;

interface Cut {
  readonly head: Node | null;
  readonly popped: Message[];
  readonly undo: StateUndo;
}

function hasKeys(record: object): boolean {
  return Object.keys(record).length > 0;
}

function undoBetween(base: State, next: State): StateUndo {
  const undo: StateUndo = {};
  for (const key of new Set([...Object.keys(base), ...Object.keys(next)])) {
    const inBase = Object.hasOwn(base, key);
    const same =
      inBase &&
      Object.hasOwn(next, key) &&
      JSON.stringify(base[key]) === JSON.stringify(next[key]);
    if (!same) undo[key] = inBase ? { v: base[key] } : null;
  }
  return undo;
}

function applyUndo(state: State, undo: StateUndo | undefined): State {
  const next = { ...state };
  for (const [key, prev] of Object.entries(undo ?? {})) {
    if (prev === null) delete next[key];
    else next[key] = prev.v;
  }
  return next;
}

export class Context {
  readonly id: string = optionalInject(CurrentScope)?.id ?? crypto.randomUUID();
  readonly pending: Message[] = shallowReactive<Message[]>([]);
  private readonly tree = inject<LinkedTree<NodeValue, BranchState>>(LinkedTree);
  private readonly messages = new WeakMap<Node, Message>();
  private readonly _state = shallowRef(new ContextState());
  private readonly _head = shallowRef<Node | null>(null);
  // Serialized state as of the latest commit; the live state diverges from it until the next one.
  private committed: State = {};
  private writing = false;
  private disposed = false;
  private _branch?: Branch;

  get state(): ContextState {
    return this._state.value;
  }

  get head(): Message | null {
    const node = this._head.value;
    return node ? this.messageOf(node) : null;
  }

  get length(): number {
    return (this._head.value?.index ?? -1) + 1;
  }

  private get branch(): Branch {
    if (!this._branch) throw new Error("Context is not initialized yet.");
    return this._branch;
  }

  constructor() {
    onScopeDispose(() => {
      this.disposed = true;
    });

    onServiceInit(async () => {
      const branch =
        (await this.tree.open(this.id)) ??
        (await this.tree.create(this.id, null, this.payload()));
      this._branch = branch;
      this._head.value = branch.head;
      this.pending.push(...branch.state.pending.map((item) => Message.deserialize(item)));
      this.committed = applyUndo(branch.state.state, branch.state.pendingUndo);
      const early = this.serialized();
      if (hasKeys(branch.state.state) || hasKeys(early)) {
        this._state.value = ContextState.deserialize(
          { ...branch.state.state, ...early },
          deserializeValue,
        );
      }

      // Pending and state are edited in place by their owners, so their persisted form is watched.
      watch(
        () => JSON.stringify(this.payload()),
        () => {
          if (!this.writing) branch.reset(branch.head, this.payload());
        },
        { flush: "sync" },
      );
    });
  }

  commit(messages?: readonly Message[]): readonly Message[] {
    this.assertActive();
    const state = this.serialized();
    const stateUndo = undoBetween(this.committed, state);
    return this.write(() => {
      if (messages?.length === 0) return [];
      const list = messages === undefined ? this.pending.splice(0) : [...messages];
      if (list.length === 0) return [];
      if (messages !== undefined) {
        const ids = new Set(messages.map((message) => message.id));
        for (let i = this.pending.length - 1; i >= 0; i--) {
          if (ids.has(this.pending[i]!.id)) this.pending.splice(i, 1);
        }
      }
      this.committed = state;
      const payload = { pending: this.pending.map((message) => Message.serialize(message)), state };
      list.forEach((message, index) => {
        const value = { message: Message.serialize(message) };
        const first = index === 0 && hasKeys(stateUndo);
        const node = this.branch.append(first ? { ...value, stateUndo } : value, payload);
        this.messages.set(node, message);
      });
      this._head.value = this.branch.head;
      return list;
    });
  }

  async uncommit(at: number): Promise<void> {
    const cut = await this.cut(at);
    if (!cut) return;
    this.committed = applyUndo(this.committed, cut.undo);
    this.write(() => {
      this.pending.unshift(...cut.popped);
      this.moveHead(cut.head);
    });
  }

  async reset(at: number, expectedNextId?: MessageId): Promise<void> {
    const cut = await this.cut(at, expectedNextId);
    if (!cut) return;
    this.committed = applyUndo(this.committed, cut.undo);
    this.write(() => {
      this._state.value = ContextState.deserialize(this.committed, deserializeValue);
      this.moveHead(cut.head);
    });
  }

  async *readBackward(options?: ContextReadOptions): AsyncIterable<ContextEntry> {
    for await (const page of this.branch.readBackward(options)) {
      for (const node of page) yield { index: node.index, message: this.messageOf(node) };
    }
  }

  async clone(
    at?: number,
    id: string = crypto.randomUUID(),
    expectedNextId?: MessageId,
  ): Promise<string> {
    this.assertActive();
    if (at === undefined) {
      await this.tree.create(id, this.branch.head, this.payload());
    } else if (at >= this.length) {
      assertIndex(at, this.length + this.pending.length);
      const count = at - this.length;
      checkCursorMessage(expectedNextId, this.pending[count]?.id);
      const pending = this.pending.slice(0, count).map((message) => Message.serialize(message));
      const state = count === this.pending.length ? this.payload() : { pending, state: this.committed };
      await this.tree.create(id, this.branch.head, state);
    } else {
      const cut = (await this.cut(at, expectedNextId))!;
      const state = { pending: [], state: applyUndo(this.committed, cut.undo) };
      await this.tree.create(id, cut.head, state);
    }
    return id;
  }

  private messageOf(node: Node): Message {
    let message = this.messages.get(node);
    if (!message) {
      message = Message.deserialize(node.value.message);
      this.messages.set(node, message);
    }
    return message;
  }

  private serialized(): State {
    return ContextState.serialize(this._state.value, serializeValue);
  }

  private payload(): BranchState {
    const pending = this.pending.map((message) => Message.serialize(message));
    const state = this.serialized();
    const pendingUndo = undoBetween(this.committed, state);
    return { pending, state, ...(hasKeys(pendingUndo) ? { pendingUndo } : {}) };
  }

  private moveHead(node: Node | null): void {
    this.branch.reset(node, this.payload());
    this._head.value = node;
  }

  // The branch is written inside; the watch must not persist a half-applied form meanwhile.
  private write<R>(fn: () => R): R {
    this.writing = true;
    try {
      return fn();
    } finally {
      this.writing = false;
    }
  }

  // What truncating the history at `at` drops; undefined when nothing would be dropped.
  private async cut(at: number, expectedNextId?: MessageId): Promise<Cut | undefined> {
    this.assertActive();
    assertIndex(at, this.length);
    if (at === this.length) {
      checkCursorMessage(expectedNextId, undefined);
      return undefined;
    }
    const before = this.branch.head;
    const popped: Message[] = [];
    let undo: StateUndo = {};
    let head: Node | null = null;
    for await (const page of this.branch.readBackward()) {
      for (const node of page) {
        if (node.index < at) {
          head = node;
          break;
        }
        popped.unshift(this.messageOf(node));
        undo = { ...undo, ...node.value.stateUndo };
      }
      if (head !== null) break;
    }
    this.assertActive();
    if (this.branch.head !== before) throw new Error("Context head changed during the walk.");
    checkCursorMessage(expectedNextId, popped[0]?.id);
    return { head, popped, undo };
  }

  private assertActive(): void {
    if (this.disposed) throw new Error(`Context "${this.id}" is disposed`);
  }
}

function assertIndex(at: number, max: number): void {
  if (!Number.isInteger(at) || at < 0 || at > max) {
    throw new RangeError(`index ${at} is out of range [0, ${max}]`);
  }
}

function checkCursorMessage(expected: MessageId | undefined, actual: MessageId | undefined): void {
  if (expected !== undefined && expected !== actual) {
    throw new RangeError("The message at the context cursor changed.");
  }
}

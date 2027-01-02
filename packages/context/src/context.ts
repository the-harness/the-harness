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
  // Carried by the first message of a commit: restores the state committed before it.
  readonly stateUndo?: StateUndo;
}

interface BranchState {
  readonly pending: readonly SerializedVariant[];
  readonly state: State;
  // Restores the committed state from the live one.
  readonly pendingUndo?: StateUndo;
}

type Node = TreeNode<NodeValue>;
type Branch = TreeBranch<NodeValue, BranchState>;

interface Cut {
  readonly head: Node | null;
  readonly popped: readonly Message[];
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

function branchState(pending: readonly Message[], state: State, committed: State): BranchState {
  const pendingUndo = undoBetween(committed, state);
  return {
    pending: pending.map((message) => Message.serialize(message)),
    state,
    ...(hasKeys(pendingUndo) ? { pendingUndo } : {}),
  };
}

// Every mutation persists the branch before publishing in-memory changes, so the watch that follows
// finds the payload unchanged and the tree skips the write.
export class Context {
  readonly id: string = optionalInject(CurrentScope)?.id ?? crypto.randomUUID();
  readonly pending: Message[] = shallowReactive<Message[]>([]);
  private readonly tree = inject<LinkedTree<NodeValue, BranchState>>(LinkedTree);
  private readonly messages = new WeakMap<Node, Message>();
  private readonly _state = shallowRef(new ContextState());
  private readonly _head = shallowRef<Node | null>(null);
  // Serialized state as of the latest commit; the live state diverges from it until the next one.
  private committed: State = {};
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
    this.assertActive();
    if (!this._branch) throw new Error("Context is not initialized yet.");
    return this._branch;
  }

  constructor() {
    onScopeDispose(() => {
      this.disposed = true;
    });

    // Pending and state are edited in place by their owners, so their persisted form is watched.
    watch(
      () => this.payload(),
      (payload) => {
        if (this._branch) this._branch.reset(this._branch.head, payload);
      },
      { flush: "sync" },
    );

    onServiceInit(async () => {
      let branch = await this.tree.open(this.id);
      if (this.disposed) return;
      branch ??= await this.tree.create(this.id, null, this.payload());
      if (this.disposed) return;
      const { pending, state, pendingUndo } = branch.state;
      this.committed = applyUndo(state, pendingUndo);
      this._head.value = branch.head;
      this.pending.push(...pending.map((item) => Message.deserialize(item)));
      const early = this.serialized();
      if (hasKeys(state) || hasKeys(early)) {
        this._state.value = ContextState.deserialize({ ...state, ...early }, deserializeValue);
      }
      // Assigned last so the watch does not persist the restored payload back.
      this._branch = branch;
    });
  }

  commit(messages?: readonly Message[]): readonly Message[] {
    this.assertActive();
    const list = messages ?? [...this.pending];
    if (list.length === 0) return [];
    const branch = this.branch;
    const ids = new Set(list.map((message) => message.id));
    const rest = messages === undefined ? [] : this.pending.filter(({ id }) => !ids.has(id));
    const state = this.serialized();
    const stateUndo = undoBetween(this.committed, state);
    const nodes = branch.append(
      list.map((message, index) => ({
        message: Message.serialize(message),
        ...(index === 0 && hasKeys(stateUndo) ? { stateUndo } : {}),
      })),
      branchState(rest, state, state),
    );
    nodes.forEach((node, index) => this.messages.set(node, list[index]!));
    this.committed = state;
    // One splice notifies once; piecewise removal would persist each intermediate pending list.
    if (rest.length !== this.pending.length) this.pending.splice(0, this.pending.length, ...rest);
    this._head.value = branch.head;
    return list;
  }

  async uncommit(at: number): Promise<void> {
    const cut = await this.cut(at);
    if (!cut) return;
    this.committed = applyUndo(this.committed, cut.undo);
    const pending = [...cut.popped, ...this.pending];
    this.branch.reset(cut.head, branchState(pending, this.serialized(), this.committed));
    this.pending.unshift(...cut.popped);
    this._head.value = cut.head;
  }

  async reset(at: number, expectedNextId?: MessageId): Promise<void> {
    const cut = await this.cut(at, expectedNextId);
    if (!cut) return;
    this.committed = applyUndo(this.committed, cut.undo);
    this.branch.reset(cut.head, branchState(this.pending, this.committed, this.committed));
    this._state.value = ContextState.deserialize(this.committed, deserializeValue);
    this._head.value = cut.head;
  }

  async *readBackward(options?: ContextReadOptions): AsyncIterable<ContextEntry> {
    for await (const page of this.branch.readBackward(options?.before)) {
      for (const node of page) yield { index: node.index, message: this.messageOf(node) };
    }
  }

  async clone(
    at?: number,
    id: string = crypto.randomUUID(),
    expectedNextId?: MessageId,
  ): Promise<string> {
    let head = this.branch.head;
    let state: BranchState;
    if (at === undefined) {
      state = this.payload();
    } else if (at >= this.length) {
      assertIndex(at, this.length + this.pending.length);
      const count = at - this.length;
      checkCursorMessage(expectedNextId, this.pending[count]?.id);
      state = count === this.pending.length
        ? this.payload()
        : branchState(this.pending.slice(0, count), this.committed, this.committed);
    } else {
      const cut = (await this.cut(at, expectedNextId))!;
      const committed = applyUndo(this.committed, cut.undo);
      head = cut.head;
      state = branchState([], committed, committed);
    }
    await this.tree.create(id, head, state);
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
    return branchState(this.pending, this.serialized(), this.committed);
  }

  // What truncating the history at `at` drops; undefined when nothing would be dropped.
  private async cut(at: number, expectedNextId?: MessageId): Promise<Cut | undefined> {
    const branch = this.branch;
    assertIndex(at, this.length);
    if (at === this.length) {
      checkCursorMessage(expectedNextId, undefined);
      return undefined;
    }
    const before = branch.head;
    const popped: Message[] = [];
    const undo: StateUndo = {};
    let head: Node | null = null;
    walk: for await (const page of branch.readBackward()) {
      for (const node of page) {
        if (node.index < at) {
          head = node;
          break walk;
        }
        popped.push(this.messageOf(node));
        Object.assign(undo, node.value.stateUndo);
      }
    }
    this.assertActive();
    if (branch.head !== before) throw new Error("Context head changed during the walk.");
    popped.reverse();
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

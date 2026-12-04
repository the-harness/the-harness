import { inject } from "@harness/di";
import { SqliteService, type SqliteMutation } from "@harness/sqlite";

export interface LinkedTreeCodec<T, S> {
  serializeValue(value: T): string;
  deserializeValue(raw: string): T;
  serializeState(state: S): string;
  deserializeState(raw: string): S;
}

export interface LinkedTreeOptions<T, S> {
  readonly codec?: LinkedTreeCodec<T, S>;
}

export interface BranchOptions<T, S> {
  readonly head?: TreeNode<T> | null;
  readonly state: S;
  readonly codec?: LinkedTreeCodec<T, S>;
}

export interface ForkBranchOptions<T, S> {
  readonly at?: TreeNode<T> | null;
  readonly state: S;
}

export interface ReadBackwardOptions {
  readonly before?: number;
}

interface NodeRow {
  readonly id: string;
  readonly parent_id: string | null;
  readonly idx: number;
  readonly value: string;
}

interface BranchRow {
  readonly id: string;
  readonly head_node_id: string | null;
  readonly state: string;
}

const updateBranch =
  "UPDATE tree_branches SET head_node_id = ?, state = ?, updated_at = ? WHERE id = ?";

const defaultCodec: LinkedTreeCodec<any, any> = {
  serializeValue: (value) => JSON.stringify(value),
  deserializeValue: (raw) => JSON.parse(raw),
  serializeState: (state) => (state === undefined ? "" : JSON.stringify(state)),
  deserializeState: (raw) => (raw === "" ? undefined : JSON.parse(raw)),
};

const BACKWARD_PAGE_SIZE = 64;
const UNRESOLVED = Symbol("unresolved");

export class TreeNode<T> {
  readonly id: string;
  readonly index: number;
  readonly parentId: string | null;

  protected readonly tree: LinkedTree<T, any>;
  private _value: T | typeof UNRESOLVED;
  private _load: (() => T) | undefined;

  constructor(
    tree: LinkedTree<T, any>,
    data: {
      readonly id: string;
      readonly index: number;
      readonly parentId: string | null;
    },
    value: T | typeof UNRESOLVED,
    load?: () => T,
  ) {
    this.tree = tree;
    this.id = data.id;
    this.index = data.index;
    this.parentId = data.parentId;
    this._value = value;
    this._load = load;
  }

  get value(): T {
    if (this._value === UNRESOLVED) {
      this._value = this._load!();
      this._load = undefined;
    }
    return this._value;
  }

  parent(): Promise<TreeNode<T> | null> {
    if (this.parentId === null) {
      return Promise.resolve(null);
    }
    return Promise.resolve(this.tree.getOrLoadNode(this.parentId, this.index - 1));
  }

  readBackward(): AsyncIterable<readonly TreeNode<T>[]> {
    return this.tree.readBackwardFrom(this.id);
  }
}

export class TreeBranch<T, S = undefined> {
  readonly id: string;

  protected readonly tree: LinkedTree<T, S>;
  protected readonly codec: LinkedTreeCodec<T, S>;
  protected _head: TreeNode<T> | null;
  protected _state: S;
  private readonly originals = new WeakMap<TreeNode<T>, TreeNode<T>>();

  constructor(
    tree: LinkedTree<T, S>,
    id: string,
    head: TreeNode<T> | null,
    state: S,
    codec?: LinkedTreeCodec<T, S>,
  ) {
    this.tree = tree;
    this.id = id;
    this._head = head;
    this._state = state;
    this.codec = codec ?? tree.getCodec();
  }

  get head(): TreeNode<T> | null {
    return this._head;
  }

  get state(): S {
    return this._state;
  }

  append(value: T, state: S): TreeNode<T> {
    const node = new TreeNode(
      this.tree,
      {
        id: crypto.randomUUID(),
        index: (this._head?.index ?? -1) + 1,
        parentId: this._head?.id ?? null,
      },
      value,
    );
    this.tree.commitNodes(this.id, [node], state, this.codec);
    this._head = node;
    this._state = state;
    return node;
  }

  rewind(state: S): TreeNode<T> | undefined {
    const current = this._head;
    if (current === null) {
      return undefined;
    }
    const parentNode =
      current.parentId !== null
        ? this.tree.getOrLoadNode(current.parentId, current.index - 1, this.codec)
        : null;
    this.tree.persistBranch(this.id, parentNode?.id ?? null, state, this.codec);
    this._head = parentNode;
    this._state = state;
    return current;
  }

  setState(state: S): void {
    this.tree.persistBranch(this.id, this._head?.id ?? null, state, this.codec);
    this._state = state;
  }

  fork(id: string, options: ForkBranchOptions<T, S>): TreeBranch<T, S> {
    const targetHead = options.at !== undefined ? options.at : this._head;
    return this.tree.branch(id, {
      head: targetHead,
      state: options.state,
      codec: this.codec,
    });
  }

  async *readBackward(options?: ReadBackwardOptions): AsyncIterable<readonly TreeNode<T>[]> {
    if (this._head === null) {
      return;
    }
    const before = options?.before;
    if (before === undefined || before > this._head.index) {
      yield* this.tree.readBackwardFrom(this._head.id, this.codec);
      return;
    }
    const targetIndex = Math.ceil(before) - 1;
    if (targetIndex < 0) {
      return;
    }
    const targetId = this.tree.findNodeIdAt(this._head, targetIndex);
    yield* this.tree.readBackwardFrom(targetId, this.codec);
  }

  updateNode(node: TreeNode<T>, value: T): void {
    if (this.tree.getCachedNode(node.id) !== node) {
      throw new Error(`Branch "${this.id}" references a node from another tree`);
    }
    const suffix: TreeNode<T>[] = [];
    let current: TreeNode<T> | null = this._head;
    while (current && current.index > node.index) {
      suffix.push(current);
      current =
        current.parentId === null
          ? null
          : this.tree.getOrLoadNode(current.parentId, current.index - 1, this.codec);
    }
    if (!current || this.originalOf(current) !== this.originalOf(node)) return;

    suffix.push(current);
    let parentId = current.parentId;
    const copies: TreeNode<T>[] = [];
    for (const original of suffix.reverse()) {
      const copy = new TreeNode(
        this.tree,
        {
          id: crypto.randomUUID(),
          parentId,
          index: original.index,
        },
        original === current ? value : original.value,
      );
      this.originals.set(copy, this.originalOf(original));
      parentId = copy.id;
      copies.push(copy);
    }
    this.tree.commitNodes(this.id, copies, this._state, this.codec);
    this._head = copies.at(-1)!;
  }

  private originalOf(node: TreeNode<T>): TreeNode<T> {
    return this.originals.get(node) ?? node;
  }
}

export class LinkedTree<T, S = undefined> {
  protected readonly sqlite = inject(SqliteService);
  protected readonly nodes = new Map<string, TreeNode<T>>();
  protected readonly branches = new Map<string, TreeBranch<T, S>>();
  protected readonly codec: LinkedTreeCodec<T, S>;

  constructor(options: LinkedTreeOptions<T, S> = {}) {
    this.codec = options.codec ?? defaultCodec;

    this.sqlite.createTable(
      "tree_nodes",
      `
      id TEXT PRIMARY KEY, parent_id TEXT, idx INTEGER NOT NULL,
      value TEXT NOT NULL, created_at INTEGER NOT NULL
    `,
    );
    this.sqlite.createTable(
      "tree_branches",
      `
      id TEXT PRIMARY KEY, head_node_id TEXT, state TEXT NOT NULL, updated_at INTEGER NOT NULL
    `,
    );
  }

  /** @internal */
  getCodec(): LinkedTreeCodec<T, S> {
    return this.codec;
  }

  branch(id: string, options: BranchOptions<T, S>): TreeBranch<T, S> {
    const codec = options.codec ?? this.codec;
    const existing = this.restoreBranch(id, codec);
    if (existing) {
      if (options.head === undefined) return existing;
      throw new Error(`Branch "${id}" already exists`);
    }
    const head = options.head ?? null;
    if (head && this.nodes.get(head.id) !== head) {
      throw new Error(`Branch "${id}" references a node from another tree`);
    }
    const branch = new TreeBranch(this, id, head, options.state, codec);
    this.sqlite.write(() => [
      [
        "INSERT INTO tree_branches (id, head_node_id, state, updated_at) VALUES (?, ?, ?, ?)",
        id,
        head?.id ?? null,
        codec.serializeState(options.state),
        Date.now(),
      ],
    ]);
    this.branches.set(id, branch);
    return branch;
  }

  async openBranch(id: string): Promise<TreeBranch<T, S> | undefined> {
    return this.restoreBranch(id, this.codec);
  }

  private restoreBranch(id: string, codec: LinkedTreeCodec<T, S>): TreeBranch<T, S> | undefined {
    const existing = this.branches.get(id);
    if (existing) return existing;
    const [row] = this.sqlite.read<BranchRow>(
      "SELECT id, head_node_id, state FROM tree_branches WHERE id = ?",
      id,
    );
    if (!row) return undefined;
    let head: TreeNode<T> | null = null;
    if (row.head_node_id !== null) {
      head = this.nodes.get(row.head_node_id) ?? null;
      if (!head) {
        const [headRow] = this.sqlite.read<NodeRow>(
          "SELECT id, parent_id, idx, value FROM tree_nodes WHERE id = ?",
          row.head_node_id,
        );
        if (!headRow) {
          throw new Error(`Branch "${id}" references missing node "${row.head_node_id}"`);
        }
        if (headRow.parent_id === null && headRow.idx !== 0) {
          throw new Error(`Branch "${id}" has an invalid parent index at node "${headRow.id}"`);
        }
        head = this.rowToNode(headRow, codec);
        this.nodes.set(head.id, head);
      }
    }
    const branch = new TreeBranch(this, id, head, codec.deserializeState(row.state), codec);
    this.branches.set(id, branch);
    return branch;
  }

  /** @internal */
  getCachedNode(id: string): TreeNode<T> | undefined {
    return this.nodes.get(id);
  }

  /** @internal */
  getOrLoadNode(
    id: string,
    expectedIndex: number,
    codec: LinkedTreeCodec<T, S> = this.codec,
  ): TreeNode<T> {
    const cached = this.nodes.get(id);
    if (cached) {
      if (cached.index !== expectedIndex) {
        throw new Error(`Tree has an invalid parent index at node "${id}"`);
      }
      return cached;
    }
    const [row] = this.sqlite.read<NodeRow>(
      "SELECT id, parent_id, idx, value FROM tree_nodes WHERE id = ?",
      id,
    );
    if (!row) {
      throw new Error(`Tree references missing node "${id}"`);
    }
    if (row.idx !== expectedIndex || (row.parent_id === null && row.idx !== 0)) {
      throw new Error(`Tree has an invalid parent index at node "${id}"`);
    }
    const node = this.rowToNode(row, codec);
    this.nodes.set(node.id, node);
    return node;
  }

  /** @internal */
  commitNodes(
    branchId: string,
    nodes: readonly TreeNode<T>[],
    state: S,
    codec: LinkedTreeCodec<T, S> = this.codec,
  ): void {
    this.sqlite.write(() => {
      const now = Date.now();
      const writes = nodes.map((node): SqliteMutation => [
        "INSERT INTO tree_nodes (id, parent_id, idx, value, created_at) VALUES (?, ?, ?, ?, ?)",
        node.id,
        node.parentId,
        node.index,
        codec.serializeValue(node.value),
        now,
      ]);
      writes.push([
        updateBranch,
        nodes.at(-1)!.id,
        codec.serializeState(state),
        now,
        branchId,
      ]);
      return writes;
    });
    for (const node of nodes) this.nodes.set(node.id, node);
  }

  /** @internal */
  persistBranch(
    branchId: string,
    headNodeId: string | null,
    state: S,
    codec: LinkedTreeCodec<T, S> = this.codec,
  ): void {
    this.sqlite.write(() => [
      [updateBranch, headNodeId, codec.serializeState(state), Date.now(), branchId],
    ]);
  }

  /** @internal */
  findNodeIdAt(head: TreeNode<T>, targetIndex: number): string {
    let current: TreeNode<T> = head;
    while (current.index > targetIndex) {
      if (current.parentId === null) {
        throw new Error(`Tree references missing node at index ${String(targetIndex)}`);
      }
      const cached = this.nodes.get(current.parentId);
      if (!cached) {
        const steps = current.index - targetIndex + 1;
        const rows = this.sqlite.read<{ id: string; parent_id: string | null; idx: number }>(
          `
          WITH RECURSIVE seek(id, parent_id, idx, depth) AS (
            SELECT id, parent_id, idx, 1 FROM tree_nodes WHERE id = ?
            UNION ALL
            SELECT n.id, n.parent_id, n.idx, seek.depth + 1
            FROM tree_nodes n JOIN seek ON n.id = seek.parent_id
            WHERE seek.depth < ?
          )
          SELECT id, parent_id, idx FROM seek
        `,
          current.parentId,
          steps,
        );
        let expected = current.index - 1;
        const seen = new Set<string>([current.id]);
        for (const row of rows) {
          if (seen.has(row.id)) {
            throw new Error(`Tree has a cycle at node "${row.id}"`);
          }
          if (row.idx !== expected) {
            throw new Error(`Tree has an invalid parent index at node "${row.id}"`);
          }
          seen.add(row.id);
          if (row.idx === targetIndex) {
            return row.id;
          }
          expected = row.idx - 1;
        }
        throw new Error(`Tree references missing node at index ${String(targetIndex)}`);
      }
      if (cached.index !== current.index - 1) {
        throw new Error(`Tree has an invalid parent index at node "${cached.id}"`);
      }
      current = cached;
    }
    return current.id;
  }

  /** @internal */
  async *readBackwardFrom(
    fromId: string,
    codec: LinkedTreeCodec<T, S> = this.codec,
  ): AsyncIterable<readonly TreeNode<T>[]> {
    const visited = new Set<string>();
    let currentId: string | null = fromId;
    let expectedIndex: number | undefined;

    while (currentId !== null) {
      let cached = this.nodes.get(currentId);
      if (!cached) {
        this.loadBackwardPage(currentId, expectedIndex, visited, codec);
        cached = this.nodes.get(currentId);
      }
      if (!cached) {
        throw new Error(`Tree references missing node "${currentId}"`);
      }

      const page: TreeNode<T>[] = [];
      let node: TreeNode<T> | undefined = cached;
      while (node !== undefined) {
        if (visited.has(node.id)) {
          throw new Error(`Tree has a cycle at node "${node.id}"`);
        }
        if (expectedIndex !== undefined && node.index !== expectedIndex) {
          throw new Error(`Tree has an invalid parent index at node "${node.id}"`);
        }
        if (node.parentId === null && node.index !== 0) {
          throw new Error(`Tree has an invalid parent index at node "${node.id}"`);
        }
        visited.add(node.id);
        page.push(node);
        expectedIndex = node.index - 1;
        currentId = node.parentId;
        node = currentId !== null ? this.nodes.get(currentId) : undefined;
      }
      yield page;
    }
  }

  private loadBackwardPage(
    startId: string,
    expectedIndex: number | undefined,
    visited: Set<string>,
    codec: LinkedTreeCodec<T, S>,
  ): void {
    const rows = this.sqlite.read<NodeRow>(
      `
      WITH RECURSIVE chain(id, parent_id, idx, value, depth) AS (
        SELECT id, parent_id, idx, value, 1 FROM tree_nodes WHERE id = ?
        UNION ALL
        SELECT n.id, n.parent_id, n.idx, n.value, chain.depth + 1
        FROM tree_nodes n JOIN chain ON n.id = chain.parent_id
        WHERE chain.depth < ?
      )
      SELECT id, parent_id, idx, value FROM chain
    `,
      startId,
      BACKWARD_PAGE_SIZE,
    );
    if (rows.length === 0) {
      throw new Error(`Tree references missing node "${startId}"`);
    }
    let nextExpected = expectedIndex;
    const pageSeen = new Set<string>();
    for (const row of rows) {
      if (visited.has(row.id) || pageSeen.has(row.id)) {
        throw new Error(`Tree has a cycle at node "${row.id}"`);
      }
      if (nextExpected !== undefined && row.idx !== nextExpected) {
        throw new Error(`Tree has an invalid parent index at node "${row.id}"`);
      }
      if (row.parent_id === null && row.idx !== 0) {
        throw new Error(`Tree has an invalid parent index at node "${row.id}"`);
      }
      pageSeen.add(row.id);
      if (!this.nodes.has(row.id)) {
        this.nodes.set(row.id, this.rowToNode(row, codec));
      }
      nextExpected = row.idx - 1;
    }
  }

  protected rowToNode(row: NodeRow, codec: LinkedTreeCodec<T, S> = this.codec): TreeNode<T> {
    return new TreeNode<T>(
      this,
      {
        id: row.id,
        index: row.idx,
        parentId: row.parent_id,
      },
      UNRESOLVED,
      () => codec.deserializeValue(row.value),
    );
  }
}

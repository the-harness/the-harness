import { inject, onServiceInit } from "@harness/di";
import { SqliteService } from "@harness/sqlite";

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

interface NodeLink {
  readonly id: string;
  readonly parent_id: string | null;
  readonly idx: number;
}

interface NodeRow extends NodeLink {
  readonly value: string;
}

const defaultCodec: LinkedTreeCodec<any, any> = {
  serializeValue: (value) => JSON.stringify(value),
  deserializeValue: (raw) => JSON.parse(raw),
  serializeState: (state) => (state === undefined ? "" : JSON.stringify(state)),
  deserializeState: (raw) => (raw === "" ? undefined : JSON.parse(raw)),
};

const PAGE_SIZE = 64;

const READ_CHAIN = `
  WITH RECURSIVE chain(id, parent_id, idx, value, depth) AS (
    SELECT id, parent_id, idx, value, 1 FROM tree_nodes WHERE id = ?
    UNION ALL
    SELECT n.id, n.parent_id, n.idx, n.value, chain.depth + 1
    FROM tree_nodes n JOIN chain ON n.id = chain.parent_id
    WHERE chain.depth < ?
  )
  SELECT id, parent_id, idx, value FROM chain`;
const READ_LINKS = `
  WITH RECURSIVE chain(id, parent_id, idx, depth) AS (
    SELECT id, parent_id, idx, 1 FROM tree_nodes WHERE id = ?
    UNION ALL
    SELECT n.id, n.parent_id, n.idx, chain.depth + 1
    FROM tree_nodes n JOIN chain ON n.id = chain.parent_id
    WHERE chain.depth < ?
  )
  SELECT id, parent_id, idx FROM chain`;

// Indexes strictly decrease along parent links, so this check also rules out cycles.
function checkLink(id: string, parentId: string | null, index: number, expected?: number): void {
  if ((expected !== undefined && index !== expected) || (parentId === null && index !== 0)) {
    throw new Error(`Tree has an invalid parent index at node "${id}"`);
  }
}

export class TreeNode<T> {
  readonly id: string;
  readonly index: number;
  readonly parentId: string | null;
  /** @internal */
  readonly origin: TreeNode<T>;
  #value: T | undefined;
  #load: (() => T) | undefined;

  constructor(id: string, index: number, parentId: string | null, load: () => T, origin?: TreeNode<T>) {
    this.id = id;
    this.index = index;
    this.parentId = parentId;
    this.origin = origin ?? this;
    this.#load = load;
  }

  get value(): T {
    if (this.#load) {
      this.#value = this.#load();
      this.#load = undefined;
    }
    return this.#value as T;
  }
}

export class TreeBranch<T, S = undefined> {
  readonly id: string;
  private readonly tree: LinkedTree<T, S>;
  private readonly codec: LinkedTreeCodec<T, S>;
  private _head: TreeNode<T> | null;
  private _state: S;

  constructor(
    tree: LinkedTree<T, S>,
    id: string,
    head: TreeNode<T> | null,
    state: S,
    codec: LinkedTreeCodec<T, S>,
  ) {
    this.tree = tree;
    this.id = id;
    this._head = head;
    this._state = state;
    this.codec = codec;
  }

  get head(): TreeNode<T> | null {
    return this._head;
  }

  get state(): S {
    return this._state;
  }

  append(value: T, state: S): TreeNode<T> {
    const head = this._head;
    const node = new TreeNode(crypto.randomUUID(), (head?.index ?? -1) + 1, head?.id ?? null, () => value);
    this.commit([node], state);
    return node;
  }

  async rewind(state: S): Promise<TreeNode<T> | undefined> {
    const current = this._head;
    if (current === null) return undefined;
    // A cached parent moves the head within the caller's synchronous run.
    const parent =
      current.parentId === null
        ? null
        : (this.tree.cachedParent(current) ?? (await this.tree.parentOf(current, this.codec)));
    this.save(parent, state);
    return current;
  }

  setState(state: S): void {
    this.save(this._head, state);
  }

  fork(id: string, options: ForkBranchOptions<T, S>): Promise<TreeBranch<T, S>> {
    return this.tree.branch(id, {
      head: options.at !== undefined ? options.at : this._head,
      state: options.state,
      codec: this.codec,
    });
  }

  async *readBackward(options: ReadBackwardOptions = {}): AsyncIterable<readonly TreeNode<T>[]> {
    let start = this._head;
    if (start === null) return;
    const { before } = options;
    if (before !== undefined && before <= start.index) {
      const index = Math.ceil(before) - 1;
      if (index < 0) return;
      start = await this.tree.seek(start, index, this.codec);
    }
    yield* this.tree.pages(start, this.codec);
  }

  async updateNode(node: TreeNode<T>, value: T): Promise<void> {
    if (this.tree.cached(node.id) !== node) {
      throw new Error(`Branch "${this.id}" references a node from another tree`);
    }
    const suffix: TreeNode<T>[] = [];
    let current = this._head;
    while (current && current.index > node.index) {
      suffix.push(current);
      current = await this.tree.parentOf(current, this.codec);
    }
    if (current?.origin !== node.origin) return;

    suffix.push(current);
    let parentId = current.parentId;
    const copies = suffix.reverse().map((original) => {
      const copyValue = original === current ? value : original.value;
      const copy = new TreeNode(crypto.randomUUID(), original.index, parentId, () => copyValue, original.origin);
      parentId = copy.id;
      return copy;
    });
    this.commit(copies, this._state);
  }

  private commit(nodes: readonly TreeNode<T>[], state: S): void {
    const now = Date.now();
    for (const node of nodes) {
      this.tree.insert(node, this.codec.serializeValue(node.value), now);
    }
    this.save(nodes.at(-1)!, state);
  }

  private save(head: TreeNode<T> | null, state: S): void {
    this.tree.updateBranch(this.id, head, this.codec.serializeState(state));
    this._head = head;
    this._state = state;
  }
}

export class LinkedTree<T, S = undefined> {
  private readonly sqlite = inject(SqliteService);
  private readonly nodes = new Map<string, TreeNode<T>>();
  private readonly branches = new Map<string, Promise<TreeBranch<T, S> | undefined>>();
  private readonly codec: LinkedTreeCodec<T, S>;

  constructor(options: LinkedTreeOptions<T, S> = {}) {
    this.codec = options.codec ?? defaultCodec;

    onServiceInit(async () => {
      await this.sqlite.createTable(
        "tree_nodes",
        "id TEXT PRIMARY KEY, parent_id TEXT, idx INTEGER NOT NULL, value TEXT NOT NULL, created_at INTEGER NOT NULL",
      );
      await this.sqlite.createTable(
        "tree_branches",
        "id TEXT PRIMARY KEY, head_node_id TEXT, state TEXT NOT NULL",
      );
    });
  }

  async branch(id: string, options: BranchOptions<T, S>): Promise<TreeBranch<T, S>> {
    const codec = options.codec ?? this.codec;
    const existing = await this.open(id, codec);
    if (existing) {
      if (options.head === undefined) return existing;
      throw new Error(`Branch "${id}" already exists`);
    }
    const head = options.head ?? null;
    if (head && this.nodes.get(head.id) !== head) {
      throw new Error(`Branch "${id}" references a node from another tree`);
    }
    if (head) await this.parentOf(head, codec);
    const branch = new TreeBranch(this, id, head, options.state, codec);
    this.sqlite.write(
      "INSERT INTO tree_branches (id, head_node_id, state) VALUES (?, ?, ?)",
      id,
      head?.id ?? null,
      codec.serializeState(options.state),
    );
    this.branches.set(id, Promise.resolve(branch));
    return branch;
  }

  openBranch(id: string): Promise<TreeBranch<T, S> | undefined> {
    return this.open(id, this.codec);
  }

  /** @internal */
  updateBranch(id: string, head: TreeNode<T> | null, state: string): void {
    this.sqlite.write(
      "UPDATE tree_branches SET head_node_id = ?, state = ? WHERE id = ?",
      head?.id ?? null,
      state,
      id,
    );
  }

  /** @internal */
  insert(node: TreeNode<T>, value: string, now: number): void {
    this.sqlite.write(
      "INSERT INTO tree_nodes (id, parent_id, idx, value, created_at) VALUES (?, ?, ?, ?, ?)",
      node.id,
      node.parentId,
      node.index,
      value,
      now,
    );
    this.nodes.set(node.id, node);
  }

  /** @internal */
  cached(id: string): TreeNode<T> | undefined {
    return this.nodes.get(id);
  }

  /** @internal */
  cachedParent(node: TreeNode<T>): TreeNode<T> | undefined {
    const parent = node.parentId === null ? undefined : this.nodes.get(node.parentId);
    if (parent) checkLink(parent.id, parent.parentId, parent.index, node.index - 1);
    return parent;
  }

  /** @internal */
  async parentOf(node: TreeNode<T>, codec: LinkedTreeCodec<T, S>): Promise<TreeNode<T> | null> {
    if (node.parentId === null) return null;
    return this.cachedParent(node) ?? this.load(node.parentId, node.index - 1, codec);
  }

  /** @internal */
  async seek(from: TreeNode<T>, index: number, codec: LinkedTreeCodec<T, S>): Promise<TreeNode<T>> {
    let node = from;
    while (node.index > index) {
      const parent = this.cachedParent(node);
      if (parent) {
        node = parent;
        continue;
      }
      const links = await this.sqlite.read<NodeLink>(READ_LINKS, node.parentId, node.index - index);
      return this.load(this.checkChain(links, node, index).id, index, codec);
    }
    return node;
  }

  /** @internal */
  async *pages(from: TreeNode<T>, codec: LinkedTreeCodec<T, S>): AsyncIterable<readonly TreeNode<T>[]> {
    let node = from;
    for (;;) {
      const page = [node];
      let parent: TreeNode<T> | undefined;
      while ((parent = this.cachedParent(node))) {
        page.push(parent);
        node = parent;
      }
      yield page;
      if (node.parentId === null) return;
      const rows = await this.sqlite.read<NodeRow>(READ_CHAIN, node.parentId, PAGE_SIZE);
      this.checkChain(rows, node, rows.at(-1)?.idx ?? node.index - 1);
      for (const row of rows) {
        if (!this.nodes.has(row.id)) this.nodes.set(row.id, this.toNode(row, codec));
      }
      node = this.nodes.get(node.parentId)!;
    }
  }

  private open(id: string, codec: LinkedTreeCodec<T, S>): Promise<TreeBranch<T, S> | undefined> {
    let branch = this.branches.get(id);
    if (!branch) {
      branch = this.restore(id, codec);
      this.branches.set(id, branch);
    }
    return branch;
  }

  private async restore(id: string, codec: LinkedTreeCodec<T, S>): Promise<TreeBranch<T, S> | undefined> {
    const [row] = await this.sqlite.read<{ head_node_id: string | null; state: string }>(
      "SELECT head_node_id, state FROM tree_branches WHERE id = ?",
      id,
    );
    if (!row) return undefined;
    const headId = row.head_node_id;
    const head = headId === null ? null : (this.nodes.get(headId) ?? (await this.load(headId, undefined, codec)));
    // Caches the parent so that rewind() of the restored head stays synchronous.
    if (head) await this.parentOf(head, codec);
    return new TreeBranch(this, id, head, codec.deserializeState(row.state), codec);
  }

  private async load(id: string, index: number | undefined, codec: LinkedTreeCodec<T, S>): Promise<TreeNode<T>> {
    const [row] = await this.sqlite.read<NodeRow>(
      "SELECT id, parent_id, idx, value FROM tree_nodes WHERE id = ?",
      id,
    );
    if (!row) throw new Error(`Tree references missing node "${id}"`);
    checkLink(row.id, row.parent_id, row.idx, index);
    const node = this.nodes.get(id) ?? this.toNode(row, codec);
    this.nodes.set(id, node);
    return node;
  }

  private checkChain<L extends NodeLink>(links: readonly L[], child: TreeNode<T>, lastIndex: number): L {
    let expected = child.index - 1;
    for (const link of links) {
      checkLink(link.id, link.parent_id, link.idx, expected);
      if (link.idx === lastIndex) return link;
      expected--;
    }
    throw new Error(`Tree references missing node "${links.at(-1)?.parent_id ?? child.parentId}"`);
  }

  private toNode(row: NodeRow, codec: LinkedTreeCodec<T, S>): TreeNode<T> {
    return new TreeNode(row.id, row.idx, row.parent_id, () => codec.deserializeValue(row.value));
  }
}

import { inject, onServiceInit } from "@harness/di";
import { SqliteService } from "@harness/sqlite";
import { treeBranchesTable, treeNodesTable } from "./schema.ts";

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

function serializeState(state: unknown): string {
  return state === undefined ? "" : JSON.stringify(state);
}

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
  #value: T | undefined;
  #load: (() => T) | undefined;

  constructor(id: string, index: number, parentId: string | null, load: () => T) {
    this.id = id;
    this.index = index;
    this.parentId = parentId;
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
  private _head: TreeNode<T> | null;
  private _state: S;

  constructor(tree: LinkedTree<T, S>, id: string, head: TreeNode<T> | null, state: S) {
    this.tree = tree;
    this.id = id;
    this._head = head;
    this._state = state;
  }

  get head(): TreeNode<T> | null {
    return this._head;
  }

  get state(): S {
    return this._state;
  }

  append(value: T, state: S): TreeNode<T> {
    const head = this._head;
    const index = (head?.index ?? -1) + 1;
    const node = new TreeNode(crypto.randomUUID(), index, head?.id ?? null, () => value);
    this.tree.insert(node);
    this.save(node, state);
    return node;
  }

  reset(head: TreeNode<T> | null, state: S): void {
    if (head && this.tree.cached(head.id) !== head) {
      throw new Error(`Branch "${this.id}" references a node from another tree`);
    }
    this.save(head, state);
  }

  // A head another open branch still points at is copied first, so that branch keeps its value.
  amend(value: T): TreeNode<T> {
    const head = this._head;
    if (head === null) throw new Error(`Branch "${this.id}" has no head to amend`);
    if (this.tree.isHeadOfAnother(head, this)) {
      const node = new TreeNode(crypto.randomUUID(), head.index, head.parentId, () => value);
      this.tree.insert(node);
      this.save(node, this._state);
      return node;
    }
    const node = new TreeNode(head.id, head.index, head.parentId, () => value);
    this.tree.replace(node);
    this._head = node;
    return node;
  }

  async *readBackward(options: ReadBackwardOptions = {}): AsyncIterable<readonly TreeNode<T>[]> {
    let start = this._head;
    if (start === null) return;
    const { before } = options;
    if (before !== undefined && before <= start.index) {
      const index = Math.ceil(before) - 1;
      if (index < 0) return;
      start = await this.tree.seek(start, index);
    }
    yield* this.tree.pages(start);
  }

  private save(head: TreeNode<T> | null, state: S): void {
    this.tree.updateBranch(this.id, head, state);
    this._head = head;
    this._state = state;
  }
}

export class LinkedTree<T, S = undefined> {
  private readonly sqlite = inject(SqliteService);
  private readonly nodes = new Map<string, TreeNode<T>>();
  private readonly branches = new Map<string, Promise<TreeBranch<T, S> | undefined>>();
  private readonly opened = new Set<TreeBranch<T, S>>();

  constructor() {
    onServiceInit(async () => {
      await this.sqlite.ensureTable(treeNodesTable);
      await this.sqlite.ensureTable(treeBranchesTable);
    });
  }

  open(id: string): Promise<TreeBranch<T, S> | undefined> {
    let branch = this.branches.get(id);
    if (!branch) {
      branch = this.restore(id);
      this.branches.set(id, branch);
    }
    return branch;
  }

  async create(id: string, head: TreeNode<T> | null, state: S): Promise<TreeBranch<T, S>> {
    if (await this.open(id)) throw new Error(`Branch "${id}" already exists`);
    if (head && this.nodes.get(head.id) !== head) {
      throw new Error(`Branch "${id}" references a node from another tree`);
    }
    const branch = new TreeBranch(this, id, head, state);
    this.sqlite.write(
      "INSERT INTO tree_branches (id, head_node_id, state) VALUES (?, ?, ?)",
      id,
      head?.id ?? null,
      serializeState(state),
    );
    this.branches.set(id, Promise.resolve(branch));
    this.opened.add(branch);
    return branch;
  }

  deleteBranch(id: string): void {
    this.sqlite.write("DELETE FROM tree_branches WHERE id = ?", id);
    this.sqlite.write(
      `WITH RECURSIVE reachable(id) AS (
         SELECT head_node_id FROM tree_branches WHERE head_node_id IS NOT NULL
         UNION
         SELECT n.parent_id FROM tree_nodes n JOIN reachable r ON n.id = r.id
         WHERE n.parent_id IS NOT NULL
       )
       DELETE FROM tree_nodes WHERE id NOT IN (SELECT id FROM reachable)`,
    );
    this.branches.delete(id);
    for (const branch of this.opened) {
      if (branch.id === id) this.opened.delete(branch);
    }
    this.pruneNodes();
  }

  private pruneNodes(): void {
    const reachable = new Set<string>();
    const pending: TreeNode<T>[] = [];
    for (const branch of this.opened) {
      const head = branch.head;
      if (head && this.nodes.has(head.id)) pending.push(head);
    }
    while (pending.length > 0) {
      const node = pending.pop()!;
      if (reachable.has(node.id)) continue;
      reachable.add(node.id);
      const parent = node.parentId === null ? undefined : this.nodes.get(node.parentId);
      if (parent) pending.push(parent);
    }
    for (const id of [...this.nodes.keys()]) {
      if (!reachable.has(id)) this.nodes.delete(id);
    }
  }

  /** @internal */
  updateBranch(id: string, head: TreeNode<T> | null, state: S): void {
    this.sqlite.write(
      "UPDATE tree_branches SET head_node_id = ?, state = ? WHERE id = ?",
      head?.id ?? null,
      serializeState(state),
      id,
    );
  }

  /** @internal */
  insert(node: TreeNode<T>): void {
    this.sqlite.write(
      "INSERT INTO tree_nodes (id, parent_id, idx, value, created_at) VALUES (?, ?, ?, ?, ?)",
      node.id,
      node.parentId,
      node.index,
      JSON.stringify(node.value),
      Date.now(),
    );
    this.nodes.set(node.id, node);
  }

  /** @internal */
  replace(node: TreeNode<T>): void {
    const value = JSON.stringify(node.value);
    this.sqlite.write("UPDATE tree_nodes SET value = ? WHERE id = ?", value, node.id);
    this.nodes.set(node.id, node);
  }

  /** @internal */
  isHeadOfAnother(node: TreeNode<T>, branch: TreeBranch<T, S>): boolean {
    for (const other of this.opened) {
      if (other !== branch && other.head?.id === node.id) return true;
    }
    return false;
  }

  /** @internal */
  cached(id: string): TreeNode<T> | undefined {
    return this.nodes.get(id);
  }

  /** @internal */
  async seek(from: TreeNode<T>, index: number): Promise<TreeNode<T>> {
    let node = from;
    while (node.index > index) {
      const parent = this.cachedParent(node);
      if (parent) {
        node = parent;
        continue;
      }
      const depth = node.index - index;
      const links = await this.sqlite.read<NodeLink>(READ_LINKS, node.parentId, depth);
      return this.load(this.checkChain(links, node, index).id, index);
    }
    return node;
  }

  /** @internal */
  async *pages(from: TreeNode<T>): AsyncIterable<readonly TreeNode<T>[]> {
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
        if (!this.nodes.has(row.id)) this.nodes.set(row.id, toNode<T>(row));
      }
      node = this.nodes.get(node.parentId)!;
    }
  }

  private cachedParent(node: TreeNode<T>): TreeNode<T> | undefined {
    const parent = node.parentId === null ? undefined : this.nodes.get(node.parentId);
    if (parent) checkLink(parent.id, parent.parentId, parent.index, node.index - 1);
    return parent;
  }

  private async restore(id: string): Promise<TreeBranch<T, S> | undefined> {
    const [row] = await this.sqlite.read<{ head_node_id: string | null; state: string }>(
      "SELECT head_node_id, state FROM tree_branches WHERE id = ?",
      id,
    );
    if (!row) return undefined;
    const headId = row.head_node_id;
    const head = headId === null ? null : (this.nodes.get(headId) ?? (await this.load(headId)));
    const state = (row.state === "" ? undefined : JSON.parse(row.state)) as S;
    const branch = new TreeBranch(this, id, head, state);
    this.opened.add(branch);
    return branch;
  }

  private async load(id: string, index?: number): Promise<TreeNode<T>> {
    const [row] = await this.sqlite.read<NodeRow>(
      "SELECT id, parent_id, idx, value FROM tree_nodes WHERE id = ?",
      id,
    );
    if (!row) throw new Error(`Tree references missing node "${id}"`);
    checkLink(row.id, row.parent_id, row.idx, index);
    const node = this.nodes.get(id) ?? toNode<T>(row);
    this.nodes.set(id, node);
    return node;
  }

  private checkChain<L extends NodeLink>(links: readonly L[], child: TreeNode<T>, last: number): L {
    let expected = child.index - 1;
    for (const link of links) {
      checkLink(link.id, link.parent_id, link.idx, expected);
      if (link.idx === last) return link;
      expected--;
    }
    throw new Error(`Tree references missing node "${links.at(-1)?.parent_id ?? child.parentId}"`);
  }
}

function toNode<T>(row: NodeRow): TreeNode<T> {
  return new TreeNode(row.id, row.idx, row.parent_id, () => JSON.parse(row.value) as T);
}

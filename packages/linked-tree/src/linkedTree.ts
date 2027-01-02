import { inject, onServiceInit } from "@harness/di";
import { SqliteService } from "@harness/sqlite";
import { treeBranchesTable, treeNodesTable } from "./schema.ts";

export interface TreeNode<T> {
  readonly id: string;
  readonly index: number;
  readonly value: T;
}

export interface TreeBranch<T, S = undefined> {
  readonly id: string;
  readonly head: TreeNode<T> | null;
  readonly state: S;
  append(values: readonly T[], state: S): readonly TreeNode<T>[];
  reset(head: TreeNode<T> | null, state: S): void;
  readBackward(before?: number): AsyncIterable<readonly TreeNode<T>[]>;
}

interface NodeRow {
  readonly id: string;
  readonly parent_id: string | null;
  readonly idx: number;
  readonly value: string;
}

interface BranchRow {
  readonly head_node_id: string | null;
  readonly state: string;
  readonly parent_id: string | null;
  readonly idx: number | null;
  readonly value: string | null;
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

const READ_BRANCH = `
  SELECT b.head_node_id, b.state, n.parent_id, n.idx, n.value
  FROM tree_branches b LEFT JOIN tree_nodes n ON n.id = b.head_node_id
  WHERE b.id = ?`;

const COLLECT_NODES = `
  WITH RECURSIVE reachable(id) AS (
    SELECT head_node_id FROM tree_branches WHERE head_node_id IS NOT NULL
    UNION
    SELECT n.parent_id FROM tree_nodes n JOIN reachable r ON n.id = r.id
    WHERE n.parent_id IS NOT NULL
  )
  DELETE FROM tree_nodes WHERE id NOT IN (SELECT id FROM reachable)`;

function serializeState(state: unknown): string {
  return state === undefined ? "" : JSON.stringify(state);
}

function parseState<S>(json: string): S {
  return (json === "" ? undefined : JSON.parse(json)) as S;
}

// Indexes strictly decrease by one along parent links down to a parentless 0, which rules out cycles.
function checkLink(id: string, parentId: string | null, index: number, expected = index): void {
  if (index !== expected || (parentId === null) !== (index === 0)) {
    throw new Error(`Tree has an invalid parent index at node "${id}"`);
  }
}

class Node<T> implements TreeNode<T> {
  // undefined until the parent row is loaded; a branch head pins every ancestor linked so far.
  parent: Node<T> | null | undefined;
  private json: string | undefined;
  private parsed: T | undefined;

  constructor(
    readonly id: string,
    readonly index: number,
    readonly parentId: string | null,
    parent: Node<T> | null | undefined,
    value: { readonly json: string } | { readonly value: T },
  ) {
    this.parent = parentId === null ? null : parent;
    if ("json" in value) this.json = value.json;
    else this.parsed = value.value;
  }

  get value(): T {
    if (this.json !== undefined) {
      this.parsed = JSON.parse(this.json) as T;
      this.json = undefined;
    }
    return this.parsed as T;
  }
}

class Branch<T, S> implements TreeBranch<T, S> {
  constructor(
    private readonly sqlite: SqliteService,
    readonly id: string,
    public head: Node<T> | null,
    public state: S,
    private stateJson: string,
  ) {}

  append(values: readonly T[], state: S): readonly TreeNode<T>[] {
    const createdAt = Date.now();
    const nodes: Node<T>[] = [];
    let parent = this.head;
    for (const value of values) {
      const index = (parent?.index ?? -1) + 1;
      const node = new Node(crypto.randomUUID(), index, parent?.id ?? null, parent, { value });
      this.sqlite.write(
        "INSERT INTO tree_nodes (id, parent_id, idx, value, created_at) VALUES (?, ?, ?, ?, ?)",
        node.id,
        node.parentId,
        node.index,
        JSON.stringify(value),
        createdAt,
      );
      nodes.push(node);
      parent = node;
    }
    this.reset(parent, state);
    return nodes;
  }

  reset(head: TreeNode<T> | null, state: S): void {
    const json = serializeState(state);
    if (head === this.head && json === this.stateJson) return;
    this.sqlite.write(
      "UPDATE tree_branches SET head_node_id = ?, state = ? WHERE id = ?",
      head?.id ?? null,
      json,
      this.id,
    );
    this.head = head as Node<T> | null;
    this.state = state;
    this.stateJson = json;
  }

  async *readBackward(before?: number): AsyncIterable<readonly TreeNode<T>[]> {
    let node = this.head;
    if (before !== undefined) {
      while (node !== null && node.index >= before) {
        node = node.parent !== undefined ? node.parent : await this.loadParent(node);
      }
    }
    while (node !== null) {
      const page = [node];
      while (node.parent) {
        node = node.parent;
        page.push(node);
      }
      yield page;
      node = node.parent === null ? null : await this.loadParent(node);
    }
  }

  // Links the next page of ancestors into the cached chain; concurrent readers reuse the first link.
  private async loadParent(child: Node<T>): Promise<Node<T>> {
    const rows = await this.sqlite.read<NodeRow>(READ_CHAIN, child.parentId, PAGE_SIZE);
    if (child.parent) return child.parent;
    let node = child;
    let first: Node<T> | undefined;
    for (const row of rows) {
      checkLink(row.id, row.parent_id, row.idx, node.index - 1);
      const parent = new Node<T>(row.id, row.idx, row.parent_id, undefined, { json: row.value });
      node.parent = parent;
      node = parent;
      first ??= parent;
    }
    if (!first) throw new Error(`Tree references missing node "${child.parentId}"`);
    return first;
  }
}

export class LinkedTree<T, S = undefined> {
  private readonly sqlite = inject(SqliteService);
  // Held weakly so an unreferenced branch releases its cached chain; a resolved miss stays cached.
  private readonly branches = new Map<
    string,
    WeakRef<Branch<T, S>> | Promise<Branch<T, S> | undefined>
  >();
  private readonly released = new FinalizationRegistry<string>((id) => {
    const entry = this.branches.get(id);
    if (entry instanceof WeakRef && entry.deref() === undefined) this.branches.delete(id);
  });

  constructor() {
    onServiceInit(async () => {
      await this.sqlite.ensureTable(treeNodesTable);
      await this.sqlite.ensureTable(treeBranchesTable);
    });
  }

  open(id: string): Promise<TreeBranch<T, S> | undefined> {
    const entry = this.branches.get(id);
    if (entry instanceof WeakRef) {
      const branch = entry.deref();
      if (branch) return Promise.resolve(branch);
    } else if (entry) {
      return entry;
    }
    const loading = this.load(id).then(
      (branch) => {
        if (branch && this.branches.get(id) === loading) this.track(branch);
        return branch;
      },
      (error: unknown) => {
        if (this.branches.get(id) === loading) this.branches.delete(id);
        throw error;
      },
    );
    this.branches.set(id, loading);
    return loading;
  }

  async create(id: string, head: TreeNode<T> | null, state: S): Promise<TreeBranch<T, S>> {
    const opened = this.open(id);
    // A concurrent create replaces the cached miss while this one waits.
    if ((await opened) || this.branches.get(id) !== opened) {
      throw new Error(`Branch "${id}" already exists`);
    }
    const json = serializeState(state);
    this.sqlite.write(
      "INSERT INTO tree_branches (id, head_node_id, state) VALUES (?, ?, ?)",
      id,
      head?.id ?? null,
      json,
    );
    const branch = new Branch(this.sqlite, id, head as Node<T> | null, state, json);
    this.track(branch);
    return branch;
  }

  delete(id: string): void {
    this.sqlite.write("DELETE FROM tree_branches WHERE id = ?", id);
    this.sqlite.write(COLLECT_NODES);
    this.branches.delete(id);
  }

  private track(branch: Branch<T, S>): void {
    this.branches.set(branch.id, new WeakRef(branch));
    this.released.register(branch, branch.id);
  }

  private async load(id: string): Promise<Branch<T, S> | undefined> {
    const [row] = await this.sqlite.read<BranchRow>(READ_BRANCH, id);
    if (!row) return undefined;
    let head: Node<T> | null = null;
    if (row.head_node_id !== null) {
      if (row.idx === null) throw new Error(`Tree references missing node "${row.head_node_id}"`);
      checkLink(row.head_node_id, row.parent_id, row.idx);
      head = new Node<T>(row.head_node_id, row.idx, row.parent_id, undefined, { json: row.value! });
    }
    return new Branch(this.sqlite, id, head, parseState<S>(row.state), row.state);
  }
}

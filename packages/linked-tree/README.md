```ts
class TreeNode<T> {
  readonly id: string;
  readonly index: number;
  readonly parentId: string | null;
  readonly value: T; // parsed from JSON on first read
}

interface ReadBackwardOptions {
  readonly before?: number; // only read nodes with index < before
}

class TreeBranch<T, S = undefined> {
  readonly id: string;
  readonly head: TreeNode<T> | null;
  readonly state: S;
  append(value: T, state: S): TreeNode<T>; // atomically appends a new node and updates head and state
  reset(head: TreeNode<T> | null, state: S): void; // atomically moves head and updates state (COW, without deleting original nodes)
  amend(value: T): TreeNode<T>; // rewrites the head value in place; copies the head first when another open branch points at it
  readBackward(options?: ReadBackwardOptions): AsyncIterable<readonly TreeNode<T>[]>; // iterates nodes backwards in pages from head or before cursor
}

class LinkedTree<T, S = undefined> { // values and states are stored as JSON
  open(id: string): Promise<TreeBranch<T, S> | undefined>; // restores head and its parent on open; rejects corrupted earlier ancestors during backward traversal
  create(id: string, head: TreeNode<T> | null, state: S): Promise<TreeBranch<T, S>>; // starts a branch at a node of this tree via COW; throws if id already exists
  deleteBranch(id: string): void; // deletes the branch and collects nodes unreachable from remaining branch heads
}
```

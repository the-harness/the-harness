```ts
class TreeNode<T> {
  readonly id: string;
  readonly index: number;
  readonly parentId: string | null;
  readonly value: T; // deserialized on first read
}

interface ReadBackwardOptions {
  readonly before?: number; // only read nodes with index < before
}

class TreeBranch<T, S = undefined> {
  readonly id: string;
  readonly head: TreeNode<T> | null;
  readonly state: S;
  append(value: T, state: S): TreeNode<T>; // atomically appends a new node and updates head and state
  rewind(state: S): Promise<TreeNode<T> | undefined>; // rewinds to parent node (COW, without deleting original nodes); completes synchronously when parent is already in memory
  setState(state: S): void;
  fork(id: string, options: ForkBranchOptions<T, S>): Promise<TreeBranch<T, S>>; // creates a new branch via COW; throws if id already exists
  readBackward(options?: ReadBackwardOptions): AsyncIterable<readonly TreeNode<T>[]>; // iterates nodes backwards in pages from head or before cursor
  updateNode(node: TreeNode<T>, value: T): Promise<void>; // updates the matching node only in this branch; ignores writes to rewound nodes
}

class LinkedTree<T, S = undefined> {
  constructor(options?: LinkedTreeOptions<T, S>);
  branch(id: string, options: BranchOptions<T, S>): Promise<TreeBranch<T, S>>;
  openBranch(id: string): Promise<TreeBranch<T, S> | undefined>; // restores head and its parent on open; rejects corrupted earlier ancestors during backward traversal
}
```

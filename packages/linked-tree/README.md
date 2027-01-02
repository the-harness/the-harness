```ts
interface TreeNode<T> {
  readonly id: string;
  readonly index: number; // 0 at the root, parent index + 1 below it
  readonly value: T; // parsed from JSON on first read
}

interface TreeBranch<T, S = undefined> {
  readonly id: string;
  readonly head: TreeNode<T> | null;
  readonly state: S;
  append(values: readonly T[], state: S): readonly TreeNode<T>[]; // atomically chains new nodes after head, moving head to the last and replacing state
  reset(head: TreeNode<T> | null, state: S): void; // atomically moves head to any node of this tree and replaces state; skipped when neither changes
  readBackward(before?: number): AsyncIterable<readonly TreeNode<T>[]>; // pages towards the root from head, or from the last node with index < before; rejects corrupted ancestors
}

class LinkedTree<T, S = undefined> { // values and states are stored as JSON; loaded nodes stay cached while a referenced branch reaches them
  open(id: string): Promise<TreeBranch<T, S> | undefined>; // repeated and concurrent opens share one branch while it is referenced
  create(id: string, head: TreeNode<T> | null, state: S): Promise<TreeBranch<T, S>>; // starts a branch at head, sharing its ancestors; throws if id exists
  delete(id: string): void; // deletes the branch and collects nodes no remaining branch head reaches
}
```

export interface TransactionEntry {
  undo?(): void;
  commit?(): void;
}

// While a provide or unprovide (or a hot update batch) runs, its effects are logged: rebuilt
// services keep their previous instance alive, and a failure undoes slots, nodes, owners and
// rebuilds; committing releases the previous instances. Nested transactions join the outer.
const transactions: TransactionEntry[][] = [];

export function logged(entry: TransactionEntry): void {
  const transaction = transactions.at(-1);
  if (transaction !== undefined) transaction.push(entry);
  else entry.commit?.();
}

export function beginTransaction(): void {
  transactions.push([]);
}

// Returns errors of releasing previous instances; the state is committed regardless.
export function commitTransaction(): unknown[] {
  const log = transactions.pop()!;
  const parent = transactions.at(-1);
  if (parent !== undefined) {
    parent.push(...log);
    return [];
  }
  return collectErrors(log, (entry) => entry.commit?.());
}

export function rollbackTransaction(): unknown[] {
  return collectErrors(transactions.pop()!.reverse(), (entry) => entry.undo?.());
}

export function collectErrors<T>(items: readonly T[], run: (item: T) => void): unknown[] {
  const errors: unknown[] = [];
  for (const item of items) {
    try {
      run(item);
    } catch (error) {
      errors.push(error);
    }
  }
  return errors;
}

export function attemptRecovery(action: () => void): void {
  try {
    action();
  } catch {
    // Keep the original failure and finish the remaining recovery steps.
  }
}

// Releasing previous instances failed after the change was committed.
export function throwErrors(errors: readonly unknown[]): void {
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, "releasing previous service instances failed");
}

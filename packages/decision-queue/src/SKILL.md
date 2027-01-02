---
name: decision-queue
description: Enqueue irreducible human decisions into the Factory Dashboard Decision Queue and inspect pending or resolved decisions via the DecisionQueue PTC namespace.
---

# DecisionQueue

Use `DecisionQueue` inside `run_code` **only** when a decision genuinely requires human judgment (e.g., merge approval, architectural tradeoff, scope ambiguity, escalation after review deadlock). Never enqueue routine implementation details.

## `DecisionQueue` PTC Namespace (`run_code`)

```ts
interface DecisionOption {
  readonly id: string;
  readonly label: string;
  readonly recommended?: boolean;
}

interface DecisionEvidence {
  readonly label: string;
  readonly urlOrPath: string;
}

interface DecisionResolution {
  readonly optionId: string;
  readonly note?: string;
  readonly resolvedAt: number;
}

interface DecisionItem {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly summary: string;
  readonly evidence?: readonly DecisionEvidence[];
  readonly options: readonly DecisionOption[];
  readonly replyToSessionId?: string;
  readonly status: "pending" | "resolved";
  readonly createdAt: number;
  readonly resolution?: DecisionResolution;
}

declare const DecisionQueue: {
  /** Enqueue a human decision card in the Factory Dashboard. Defaults replyToSessionId to the current session so you are automatically woken with a JSON decision_resolved payload when resolved. */
  enqueue(input: {
    readonly kind: string;
    readonly title: string;
    readonly summary: string;
    readonly evidence?: readonly DecisionEvidence[];
    readonly options: readonly DecisionOption[];
    readonly replyToSessionId?: string;
  }): DecisionItem;

  /** List decisions (all by default, or filter by status). */
  list(opts?: { readonly status?: "pending" | "resolved" }): readonly DecisionItem[];
};
```

## Usage Guidelines

- Keep `summary` concise (`<= 3` lines) and actionable.
- Provide 2-4 crisp `options` and mark one as `recommended: true` when you have a clear recommendation.
- Attach `evidence` links (PR URLs, issue URLs, or file paths) so the human can verify quickly.
- When the human resolves the decision, `replyToSessionId` receives a JSON message with `{ type: "decision_resolved", decisionId, kind, title, optionId, optionLabel, note?, resolvedAt }`.

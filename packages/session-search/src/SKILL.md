---
name: history-search
description: Search and inspect current or prior session message history via the HistorySearch PTC namespace (search, messages, raw). Use when recalling prior sessions, earlier decisions, or details missing from the current context (such as after compaction).
---

# HistorySearch

Search and read session message history inside `run_code`. For listing/creating/archiving/messaging global sessions, use `Sessions`.

## `HistorySearch` PTC Namespace (`run_code`)

```ts
declare const HistorySearch: {
  /** Full-text search across indexed messages (returns truncated snippets + neighbor context). */
  search(query: string, opts?: {
    sessionId?: string;  // Omit to search all sessions; pass Sessions.selfId for self
    cwd?: string;
    after?: number;
    before?: number;
    contextLimit?: number; // 0..6, default 2
    limit?: number;        // 1..100, default 20
  }): Promise<Array<{
    sessionId: string;
    isCurrent?: true;
    messageId: string;
    role: string;
    timestamp: number;
    text: string;
    context: Array<{ messageId: string; role: string; text: string }>;
  }>>;

  /** Bounded message retrieval: paginate a session (default newest-first) or expand around an anchor message. */
  messages(opts?: {
    sessionId?: string;    // Defaults to current session
    around?: string;       // Anchor messageId; switches to context window mode
    relation?: "timeline" | "parents";
    beforeCount?: number;  // 0..50, default 5 (with around)
    afterCount?: number;   // 0..50, default 5 (with around)
    after?: number;        // Epoch ms lower bound (session pagination mode)
    before?: number;       // Epoch ms upper bound (session pagination mode)
    cursor?: number;       // nextCursor from previous page
    limit?: number;        // 1..200, default 20
  }): Promise<{
    messages: Array<{ messageId: string; role: string; timestamp: number; text: string }>;
    nextCursor: number | null;
    hasMore: boolean;
  }>;

  /** Read untruncated message or tool payload in character windows. */
  raw(messageId: string, opts?: {
    sessionId?: string;    // Defaults to current session
    offset?: number;       // >= 0, default 0
    limit?: number;        // 1..100000, default 10000
  }): Promise<{
    text: string;
    totalLength: number;
    offset: number;
    hasMore: boolean;
  } | null>;
};
```

## Usage Patterns

- **Query self (e.g. after compaction)**: `await HistorySearch.search("auth token", { sessionId: Sessions.selfId })` or `await HistorySearch.messages({ limit: 20 })`.
- **Discover other session IDs**: Use `await Sessions.list()` (or search across all sessions by omitting `sessionId`), then pass a target `id` to `search()` or `messages()`.
- **Expand a search hit**: `await HistorySearch.messages({ sessionId: hit.sessionId, around: hit.messageId, beforeCount: 5, afterCount: 5 })`.
- **Read full untruncated output**: `await HistorySearch.raw(hit.messageId, { sessionId: hit.sessionId, offset: 0, limit: 10000 })`.
- **Strict options**: Unknown option keys throw `TypeError`; out-of-range numeric bounds throw `RangeError`.

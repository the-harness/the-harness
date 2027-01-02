---
name: sessions
description: Manage global sessions (list, create, archive/unarchive) and send asynchronous messages to other sessions via the Sessions PTC namespace.
---

# Sessions

Manage global Harness sessions and send asynchronous messages to other sessions inside `run_code`. For searching message history, use `HistorySearch`; for coordinating a local team spawned from this session, use `AgentTeam`.

## `Sessions` PTC Namespace (`run_code`)

```ts
interface SessionEntry {
  readonly id: string;
  readonly parentId?: string;
  readonly archived?: true;
  readonly archivedAt?: number;
  /** Raw serialized SessionDigest fields (e.g. title, workspaceId, preset, modelId, status, createdAt, updatedAt). */
  readonly digest: Readonly<Record<string, unknown>>;
}

declare const Sessions: {
  /** Current session ID. */
  readonly selfId: string;

  /** List non-draft sessions (active only by default; pass { includeArchived: true } to include archived sessions). */
  list(opts?: { readonly includeArchived?: boolean }): Promise<readonly SessionEntry[]>;

  /** Create a new session and return its session ID. Inherits the current session's workspaceId by default. */
  create(opts?: {
    readonly title?: string;
    readonly parentId?: string;
    readonly workspaceId?: string;
  }): Promise<string>;

  /**
   * Deliver a user prompt to the target session and trigger it to run (fire-and-forget, does not wait for a reply).
   * If you need a reply, include Sessions.selfId in prompt and instruct the target session to respond via Sessions.sendMessage(senderId, ...).
   */
  sendMessage(targetId: string, prompt: string): Promise<void>;

  /** Archive a session (cannot archive the current session). */
  archive(id: string): Promise<void>;

  /** Unarchive a previously archived session. */
  unarchive(id: string): Promise<void>;
};
```

## Usage Patterns

- **Discover sessions**: `const list = await Sessions.list()` (or `{ includeArchived: true }`). Each entry's `digest` carries raw serialized `SessionDigest` fields such as `core:session-title:title`, `core:session:workspaceId`, `core:session:updatedAt`, `core:session-status:value`.
- **Create a session**: `const id = await Sessions.create({ title: "Follow-up" })`. Omit `parentId` for a top-level session, or pass `parentId: Sessions.selfId` to attach it under the current session.
- **Fire-and-forget messaging**: `await Sessions.sendMessage(targetId, prompt)` always triggers a step on the target session and returns immediately without waiting for completion.
- **Requesting a reply**: Include `Sessions.selfId` in `prompt` and instruct the target session to call `Sessions.sendMessage(senderId, ...)` when done.
- **Lifecycle**: Use `Sessions.archive(id)` / `Sessions.unarchive(id)` to organize sessions. Archiving `Sessions.selfId` is rejected.

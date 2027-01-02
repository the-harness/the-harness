---
name: agent-team
description: Coordinate multiple Agent Sessions (spawn, fork, peer-to-peer send/wait, btw side-questions, and abort) via the AgentTeam PTC namespace.
---

# AgentTeam

Coordinate multiple runtime `Session`s in `run_code`. Every agent is a `Session` (the root session is `'coordinator'`); `AgentPreset` is only the blueprint a session runs.

## `AgentTeam` PTC Namespace (`run_code`)

```ts
interface SpawnSessionOptions {
  /** Unique session name within the team (defaults to 'session-N'). */
  readonly name?: string;
  /** Losslessly fork caller context (preserves active thinking/text and pairs pending tool calls). */
  readonly fork?: boolean;
  /** AgentPreset ID or .ts module path (defaults to caller preset). */
  readonly preset?: string;
  /** Override model ID and optional model options (e.g. { id, options: { reasoning: 'high' } }). */
  readonly model?:
    | string
    | { readonly id: string; readonly options?: Readonly<Record<string, unknown>> };
}

interface TeamModelInfo {
  readonly id: string;
  readonly name: string;
  readonly providerId?: string;
}

interface TeamSessionStatus {
  readonly id: string;
  readonly name: string;
  readonly preset?: string;
  readonly isRunning: boolean;
  /** Last stop error or abort reason when idle, if any. */
  readonly error?: string;
}

interface TeamMessage {
  readonly from: string;
  readonly data: unknown;
}

interface TeamSession {
  readonly id: string;
  readonly name: string;
  /** Deliver structured data to this session (wakes if idle, queues for next step if running, or resolves its active wait()). */
  send(data: unknown): Promise<void>;
  /** Block until this session calls send() to you, or return null on timeoutMs. */
  wait(timeoutMs?: number): Promise<TeamMessage | null>;
  /** Ask a read-only, zero-tool side question against this session's live context without polluting either session. */
  btw(question: string): Promise<string>;
  /** Immediately abort this session's current execution without sending a message. */
  abort(reason?: string): Promise<void>;
  status(): Promise<TeamSessionStatus>;
}

declare const AgentTeam: {
  /** Current session's team name ('coordinator' for the root session). */
  readonly self: string;
  /** Create a new idle session (runtime is ready on return; call session.send() to start it). */
  spawn(options?: SpawnSessionOptions): Promise<TeamSession>;
  get(target: string): Promise<TeamSession | undefined>;
  /** Zero-cost snapshot of all sessions in the team. */
  sessions(): Promise<readonly TeamSessionStatus[]>;
  /** List available models (use when overriding `model` in `spawn()`; omit `model` to inherit caller model & reasoning options). */
  models(): Promise<readonly TeamModelInfo[]>;
  /** Send structured data to one or more sessions (wakes idle, queues for next step if running, or resolves active wait()). */
  send(to: string | readonly string[], data: unknown): Promise<void>;
  /** Wait for the next explicit send() addressed to you (optionally filtered by sender(s) and timeoutMs). */
  wait(options?: {
    readonly from?: string | readonly string[];
    readonly timeoutMs?: number;
  }): Promise<TeamMessage | null>;
  /** Read-only, zero-tool side question on a target session's live context. */
  btw(target: string, question: string): Promise<string>;
  /** Abort one or more running sessions cleanly. */
  abort(target: string | readonly string[], reason?: string): Promise<void>;
};
```

## Coordination Contract & Patterns

- **Explicit messaging only**: Turn output NEVER counts as a message. A session communicates ONLY via explicit `AgentTeam.send(to, data)`.
- **Flexible payloads & multi-target**: `send(to, data)` accepts any JSON-serializable value (`string | object | ...`) and supports multiple targets (`string | string[]`).
- **Delivery semantics**:
  - If the target is currently blocked in `AgentTeam.wait(...)` matching `from`, `wait()` consumes `{ from, data }` directly.
  - Otherwise, the message is formatted into a `[Team message from <from>]` user message: it wakes an idle session to start a new turn, or queues into a running session's next step.
- **Peer-to-peer without relaying**: Peers can message each other directly (e.g. `AgentTeam.send(['peer', 'coordinator'], payload)`) without relaying through `coordinator`.
- **Two clean coordination idioms**:
  - **Idle-wakeup loop (recommended for peers)**: Tell each worker to call `AgentTeam.send(...)` and immediately end its turn (do not call `wait()`), waking naturally when the next message arrives.
  - **Ordered start**: When order matters, brief the second mover first and `await AgentTeam.wait({ from: "second" })` for a `{ type: "ready" }` ack before kicking off the first mover.
- **Side-channel inspection (`btw`)**: Use `AgentTeam.btw(target, question)` for zero-tool read-only inspection of a session's live context without interrupting or polluting either session.

## Minimal Example

```ts
const [pro, con] = await Promise.all([
  AgentTeam.spawn({ name: "pro" }),
  AgentTeam.spawn({ name: "con" }),
]);

await con.send({ type: "briefing", instructions: "Reply ready, then wait for pro." });
await AgentTeam.wait({ from: "con", timeoutMs: 60_000 });

await pro.send({ type: "start", instructions: "Send opening to ['con', 'coordinator']." });

const replies = [];
while (replies.length < 2) {
  const msg = await AgentTeam.wait({ from: ["pro", "con"], timeoutMs: 120_000 });
  if (!msg) break;
  replies.push(msg);
}
inspect(replies);
```

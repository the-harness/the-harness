---
name: automation
description: Create, update, and verify global code-based automations (scheduled cron, reactive timestamp wakeups, event hooks, and multi-stage persistent workflows) in the automations directory.
---

# Global Automations

Each automation is a self-contained directory under `{{AUTOMATIONS_DIR}}/<id>/`:

```text
{{AUTOMATIONS_DIR}}/
  <id>/
    index.ts      # default-exports defineAutomation({ id, name, description, ... })
    logs/
      <runId>.log # auto-created per run (START, logAutomation(), END)
```

- Editing `.ts`/`.mts` inside `<id>/` (excluding `logs/`) hot-reloads that automation automatically without restarting the server.
- Keep `id` matching `<id>`, and keep all code, comments, names, and state labels in English.
- For `@harness/*` package APIs and types (`@harness/automation`, `@harness/session-manager`, `@harness/session-communication`, `@harness/llm`, etc.), use the `harness-source` skill (`HarnessSource`, e.g. `packages/automation/README.md` and `packages/automation/src/types.ts`).

## `Automation` PTC Namespace (`run_code`)

```ts
// Rooted at {{AUTOMATIONS_DIR}}; see packages/automation/src/ptc.ts via HarnessSource for full return types.
declare const Automation: FsReadCapabilities & FsWriteCapabilities & {
  list(): Promise<readonly AutomationSnapshot[]>; // auto-flushes pending file-watcher reloads
  runs(automationId?: string, limit?: number): Promise<readonly AutomationRunInfo[]>;
  log(runId: string, tailLines?: number): Promise<string>;
  trigger(id: string, payload?: unknown): Promise<{ readonly runId: string }>;
  setEnabled(id: string, enabled: boolean): Promise<void>;
  cancelRun(runId: string): Promise<boolean>;
  resetState(id: string): Promise<void>;
  reload(): Promise<void>;
};
```

Workflow:
1. Write `<id>/index.ts` via `await Automation.writeFile("<id>/index.ts", code)`.
2. Verify load via `await Automation.list()` (`status === "active"`, no `error`).
3. Test & inspect via `await Automation.trigger("<id>")`, `await Automation.runs("<id>", 10)`, and `await Automation.log(runId, 200)`.

## Non-Obvious Rules & Conventions

- **Synchronous `setup()`**: `useCron`, `useAt`, `useAutomationState`, and DI `inject()` must be called **synchronously at the top level of `setup()`**, never inside `async` functions or `watch` callbacks.
- **Persistent state (`AutomationState`)**: Subclass `AutomationState`, annotate each variant with `@variant("<author>:<name>:<state>")` and `override readonly label = "..."`, and pass the base class type parameter to `useAutomationState<WatchState>(() => IdleState.create({}))`.
- **Reactive wakeups (`useAt`)**: `useAt(() => timestampOrUndefined, fn)` persists and schedules a wakeup whenever the getter returns a timestamp; return `undefined` to disarm.
- **Manual trigger (`run`)**: `defineAutomation({ ..., run(signal, payload) { ... } })` is optional; it backs `Automation.trigger(id)` and the sidebar `Run Now` button.
- **Custom event triggers (`runAutomation`)**: Wrap `HookSlot` or custom callbacks in `runAutomation({ source, meta? }, fn)` so they get tracked runs and `.log` files.
- **Logging (`logAutomation`)**: Call `logAutomation("...")` inside `useCron` / `useAt` / `run` / `runAutomation` callbacks to append timestamped lines to the active run's `.log` file.
- **Sending agent prompts**: Use `await communication.send(sid, messages, signal)` to deliver messages to a session and wake it if idle.

## Minimal Idiom Example

```ts
import {
  AutomationState,
  defineAutomation,
  logAutomation,
  useAt,
  useAutomationState,
  useCron,
} from "@harness/automation";
import { inject } from "@harness/di";
import { TextBlock, UserMessage } from "@harness/llm";
import { SessionCommunication } from "@harness/session-communication";
import { SessionManager } from "@harness/session-manager";
import { variant } from "@harness/variants";
import { z } from "zod";

abstract class WatchState extends AutomationState {}

@variant("user:watch:idle")
class IdleState extends WatchState {
  override readonly label = "Idle";
}

@variant("user:watch:polling")
class PollingState extends WatchState.withFields({ nextPollAt: z.number() }) {
  override readonly label = "Polling";
}

export default defineAutomation({
  id: "experiment-watch",
  name: "Experiment Watch",
  description: "Trigger at 09:00 and poll every 5m until done",

  setup() {
    const sessions = inject(SessionManager);
    const communication = inject(SessionCommunication);
    const state = useAutomationState<WatchState>(() => IdleState.create({}));

    useCron({ id: "daily", cron: "0 9 * * *", timezone: "Asia/Shanghai", persistent: true }, () => {
      if (state.value instanceof IdleState) {
        state.value = PollingState.create({ nextPollAt: Date.now() + 5 * 60_000 });
      }
    });

    useAt(
      () => (state.value instanceof PollingState ? state.value.nextPollAt : undefined),
      async (signal) => {
        if (!(state.value instanceof PollingState)) return;
        const sid = await sessions.create();
        logAutomation(`Checking status in session ${sid}`);
        await communication.send(
          sid,
          [UserMessage.create({ content: [TextBlock.create({ text: "Check experiment status." })] })],
          signal,
        );
        state.value = IdleState.create({});
      },
    );
  },
});
```

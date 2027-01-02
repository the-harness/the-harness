import {
  CodexQuickJsRuntimeService,
  type CodexQuickJsCellResult,
  type CodexQuickJsExecuteOptions,
} from "@harness/codex-quickjs-runtime";
import type { ExecSessionStoreOptions } from "@harness/codex-tools";
import type { WorkspaceToolHandler } from "@harness/codex-tools/executor";
import { inject, useServices } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { pushStream, StreamServerService, type StreamContext } from "@harness/stream";

type Script = Omit<CodexQuickJsExecuteOptions, "onToolCall" | "onNotify" | "signal" | "observeSignal">;
type Event = { type: "ready" } | { type: "started"; id: string } | { type: "notify"; id: string; text: string };

function codeMode(runtime: CodexQuickJsRuntimeService, invoke: WorkspaceToolHandler) {
  const observers = new Map<string, AbortController>();
  let listener: { send: (event: Event) => void; sent: number; signal?: AbortSignal } | undefined;

  async function observe(
    id: string,
    run: (signal: AbortSignal, notify: (text: string) => void) => Promise<CodexQuickJsCellResult>,
  ) {
    const current = listener;
    if (!current) throw new Error("Codex notifications are disconnected");
    const controller = new AbortController();
    observers.set(id, controller);
    current.send({ type: "started", id });
    try {
      const result = await run(controller.signal, (text) => {
        current.send({ type: "notify", id, text });
      });
      return { result, sent: current.sent };
    } finally {
      observers.delete(id);
    }
  }

  return {
    notifications: (_: void, { signal }: StreamContext) => pushStream<Event>(async (push) => {
      if (listener) throw new Error("Codex notifications already connected");
      listener = {
        signal,
        sent: 0,
        send(event) {
          this.sent++;
          push(event);
        },
      };
      listener.send({ type: "ready" });
      if (signal && !signal.aborted) {
        await new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
      }
      listener = undefined;
    }),
    exec(input: { id: string; script: Script; workspaceOptions?: ExecSessionStoreOptions }) {
      return observe(input.id, (observeSignal, onNotify) => runtime.execute({
        ...input.script,
        signal: listener?.signal,
        observeSignal,
        onNotify,
        onToolCall: (name, args, signal) => invoke(name, args, signal, input.workspaceOptions),
      }));
    },
    wait(input: { id: string; cellId: string; yieldTimeMs?: number; terminate?: boolean }) {
      return observe(input.id, (signal) => runtime.wait(input.cellId, {
        signal, yieldTimeMs: input.yieldTimeMs, terminate: input.terminate,
      }));
    },
    release({ id }: { id: string }) {
      observers.get(id)?.abort();
    },
  };
}

export type CodeModeApi = typeof codeMode;

export function useCodexCodeModeExecutor(invoke: WorkspaceToolHandler): void {
  useServices([CodexQuickJsRuntimeService]);
  const { notifications, ...rpc } = codeMode(inject(CodexQuickJsRuntimeService), invoke);
  inject(StreamServerService).useHandlers("codex-code-mode", { notifications });
  inject(RpcServerService).useHandlers("codex-code-mode", rpc);
}

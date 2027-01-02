import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import type { CodexQuickJsWaitOptions } from "@harness/codex-quickjs-runtime";
import { inject, onServiceInit } from "@harness/di";
import { RpcClientService, type RpcApiClient } from "@harness/rpc";
import { StreamClientService, type StreamApiClient } from "@harness/stream";
import { onScopeDispose } from "reactivity";
import type { CodeModeApi } from "./executor/index.ts";

type Rpc = RpcApiClient<CodeModeApi>;
type ExecuteOptions = Parameters<Rpc["exec"]>[0]["script"] & {
  signal: AbortSignal;
  observeSignal: AbortSignal;
  onNotify: (text: string) => void;
  workspaceOptions?: Parameters<Rpc["exec"]>[0]["workspaceOptions"];
};

export class RemoteRuntime {
  private readonly lifetime = new AbortController();
  private readonly events = new EventEmitter();
  private readonly running = new Map<string, () => void>();
  private received = 0;
  private rpc!: Rpc;

  constructor() {
    const rpc = inject(RpcClientService);
    const stream = inject(StreamClientService);
    onServiceInit(() => {
      this.rpc = rpc.use<CodeModeApi>("codex-code-mode");
      void this.listen(stream.use<CodeModeApi>("codex-code-mode"));
    });
    onScopeDispose(() => this.lifetime.abort());
  }

  private async listen(stream: StreamApiClient<CodeModeApi>) {
    try {
      for await (const event of stream.notifications(undefined, this.lifetime.signal)) {
        if (event.type === "notify") this.events.emit(event.id, event.text);
        if (event.type === "started") this.events.emit(`started:${event.id}`);
        this.received++;
        this.events.emit("progress");
      }
      throw new Error("Codex code mode session disconnected");
    } catch (error) {
      this.lifetime.abort(error);
    } finally {
      for (const dispose of this.running.values()) dispose();
    }
  }

  // An RPC response can arrive before the notifications sent ahead of it.
  private async flush(count: number) {
    const { signal } = this.lifetime;
    signal.throwIfAborted();
    while (this.received < count) await once(this.events, "progress", { signal });
  }

  private async observe(
    id: string,
    signal: AbortSignal | undefined,
    call: (input: Parameters<Rpc["release"]>[0]) => ReturnType<Rpc["exec"]>,
  ) {
    await this.flush(1);
    const input = { id };
    const release = () => {
      void this.rpc.release(input, this.lifetime.signal).catch((error) => this.lifetime.abort(error));
    };
    // Release only after W has installed the observer, even when already requested.
    const start = () => {
      if (signal?.aborted) release();
      else signal?.addEventListener("abort", release);
    };
    this.events.once(`started:${id}`, start);
    try {
      const { result, sent } = await call(input);
      await this.flush(sent);
      if (result.status !== "running") this.running.get(result.cellId)?.();
      return result;
    } finally {
      this.events.off(`started:${id}`, start);
      signal?.removeEventListener("abort", release);
    }
  }

  async execute({ signal, onNotify, observeSignal, workspaceOptions, ...script }: ExecuteOptions) {
    const id = randomUUID();
    this.events.on(id, onNotify);
    const stop = () => this.events.off(id, onNotify);
    const foreground = AbortSignal.any([signal, observeSignal]);
    const result = await this.observe(id, foreground, (input) => {
      signal.throwIfAborted();
      return this.rpc.exec({ ...input, script, workspaceOptions }, this.lifetime.signal);
    }).catch((error) => {
      stop();
      throw error;
    });
    if (result.status !== "running" || signal.aborted) {
      stop();
      return result.status === "running" ? this.wait(result.cellId, { terminate: true }) : result;
    }

    const abort = () => {
      void this.wait(result.cellId, { terminate: true }).catch((error) => this.lifetime.abort(error));
    };
    signal.addEventListener("abort", abort, { once: true });
    this.running.set(result.cellId, () => {
      signal.removeEventListener("abort", abort);
      this.running.delete(result.cellId);
      stop();
    });
    return result;
  }

  wait(cellId: string, { signal, ...options }: CodexQuickJsWaitOptions = {}) {
    return this.observe(randomUUID(), signal, (input) =>
      this.rpc.wait({ ...input, cellId, ...options }, this.lifetime.signal),
    );
  }
}

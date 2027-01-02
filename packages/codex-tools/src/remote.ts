import { inject, onServiceInit } from "@harness/di";
import { RpcClientService, type RpcApiClient } from "@harness/rpc";
import { StreamClientService, type StreamApiClient } from "@harness/stream";
import { onScopeDispose } from "reactivity";
import type { ExecRequestContext, ExecSessionStoreOptions } from "./executor/exec.ts";
import type { CodexWorkspace } from "./executor/index.ts";
import type { ExecCommandArgs, WriteStdinArgs } from "./parameters.ts";
import type { WorkspaceClient } from "./workspace.ts";

export function useRemoteWorkspace(options: ExecSessionStoreOptions): WorkspaceClient {
  const streams = inject(StreamClientService);
  const rpcs = inject(RpcClientService);
  let stream: StreamApiClient<CodexWorkspace>;
  let rpc: RpcApiClient<CodexWorkspace>;
  onServiceInit(() => {
    stream = streams.use<CodexWorkspace>("codex-workspace");
    rpc = rpcs.use<CodexWorkspace>("codex-workspace");
  });
  const lifetime = new AbortController();
  onScopeDispose(() => lifetime.abort(new Error("Codex workspace scope disposed")));

  async function command(
    input: { method: "exec"; args: ExecCommandArgs } | { method: "stdin"; args: WriteStdinArgs },
    context: ExecRequestContext = {},
  ) {
    const request = crypto.randomUUID();
    const controller = new AbortController();
    const signal = AbortSignal.any([
      controller.signal,
      lifetime.signal,
      ...(context.signal ? [context.signal] : []),
    ]);
    const steer = () => {
      void rpc.steer({ request }, signal).catch((error) => controller.abort(error));
    };
    try {
      for await (const event of stream.command({ ...input, options, request }, signal)) {
        if (event.type === "ready") {
          if (context.steerSignal?.aborted) steer();
          else context.steerSignal?.addEventListener("abort", steer, { once: true });
        } else if (event.type === "data") {
          context.reportOutput?.(event.text);
        } else {
          return event.text;
        }
      }
      throw new Error("Codex workspace command ended without a result");
    } finally {
      context.steerSignal?.removeEventListener("abort", steer);
      controller.abort();
    }
  }
  return {
    execCommand: (args, context) => command({ method: "exec", args }, context),
    writeStdin: (args, context) => command({ method: "stdin", args }, context),
    applyPatch: (input, signal) => rpc.applyPatch(input, signal),
    viewImage: (input, signal) => rpc.viewImage(input, signal),
  };
}

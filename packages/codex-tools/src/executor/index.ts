import { CodexApplyPatchService } from "@harness/codex-apply-patch";
import { CwdService } from "@harness/cwd";
import { inject, optionalInject, useServices } from "@harness/di";
import { JobService } from "@harness/jobs";
import { RpcServerService, type RpcContext } from "@harness/rpc";
import { pushStream, StreamServerService, type StreamContext } from "@harness/stream";
import { getCurrentScope } from "reactivity";
import {
  applyPatchParameters,
  execCommandParameters,
  viewImageParameters,
  writeStdinParameters,
  type ApplyPatchArgs,
  type ExecCommandArgs,
  type ViewImageArgs,
  type WriteStdinArgs,
} from "../parameters.ts";
import { executeApplyPatch } from "./apply-patch.ts";
import { ExecSessionStore, type ExecSessionStoreOptions } from "./exec.ts";
import { executeViewImage } from "./view-image.ts";

type Command = { request: string; options: ExecSessionStoreOptions } & (
  | { method: "exec"; args: ExecCommandArgs }
  | { method: "stdin"; args: WriteStdinArgs }
);

type CommandEvent = { type: "ready" } | { type: "data" | "done"; text: string };

function codexWorkspace(jobs: JobService, cwd: CwdService, patch: CodexApplyPatchService) {
  const scope = getCurrentScope()!;
  const requests = new Map<string, AbortController>();
  let store: ExecSessionStore | undefined;

  function commands(options?: ExecSessionStoreOptions) {
    if (!scope.active) throw new Error("Codex workspace is closed");
    return store ??= scope.run(() => new ExecSessionStore(jobs, cwd, patch, options))!;
  }

  const invoke: WorkspaceToolHandler = async (name, args, signal, options) => {
    signal.throwIfAborted();
    switch (name) {
      case "exec_command":
        return commands(options).execCommand(execCommandParameters.parse(args), { signal });
      case "write_stdin":
        return commands(options).writeStdin(writeStdinParameters.parse(args), { signal });
      case "apply_patch":
        return executeApplyPatch(patch, applyPatchParameters.parse(args).patch);
      case "view_image": {
        const image = await executeViewImage(cwd, viewImageParameters.parse(args).path, signal);
        return { content: [{ type: "image", ...image, detail: "high" }] };
      }
      default:
        throw new Error(`Unknown workspace tool '${name}'`);
    }
  };

  return {
    invoke,
    command: (input: Command, { signal }: StreamContext) =>
      pushStream<CommandEvent>(async (push) => {
        const store = commands(input.options);
        const steer = new AbortController();
        requests.set(input.request, steer);
        try {
          push({ type: "ready" });
          const context = {
            signal,
            steerSignal: steer.signal,
            reportOutput: (text: string) => push({ type: "data", text }),
          };
          const text = input.method === "exec"
            ? await store.execCommand(input.args, context)
            : await store.writeStdin(input.args, context);
          push({ type: "done", text });
        } finally {
          requests.delete(input.request);
        }
      }),

    steer({ request }: { request: string }) {
      requests.get(request)?.abort();
    },
    applyPatch: (input: ApplyPatchArgs) => executeApplyPatch(patch, input.patch),
    viewImage: (input: ViewImageArgs, { signal }: RpcContext) =>
      executeViewImage(cwd, input.path, signal ?? AbortSignal.any([])),
  };
}

export type WorkspaceToolHandler = (
  name: string,
  args: unknown,
  signal: AbortSignal,
  options?: ExecSessionStoreOptions,
) => Promise<unknown>;

export type CodexWorkspace = Omit<ReturnType<typeof codexWorkspace>, "invoke">;

export function useCodexWorkspace(): WorkspaceToolHandler {
  useServices([
    JobService,
    ...(optionalInject(CwdService) ? [] : [CwdService]),
    CodexApplyPatchService,
  ]);
  const { invoke, command, ...rpc } = codexWorkspace(
    inject(JobService),
    inject(CwdService),
    inject(CodexApplyPatchService),
  );
  inject(StreamServerService).useHandlers("codex-workspace", { command });
  inject(RpcServerService).useHandlers("codex-workspace", rpc);
  return invoke;
}

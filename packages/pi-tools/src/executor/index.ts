import { CwdService } from "@harness/cwd";
import { inject, optionalInject } from "@harness/di";
import { useExecutorSession } from "@harness/executor-runtime";
import { RpcServerService, type RpcContext } from "@harness/rpc";
import { pushStream, StreamServerService, type StreamContext } from "@harness/stream";
import { executeBash, formatBashResultText, runLocalBash } from "./bash.ts";
import { executeEdit } from "./edit.ts";
import { executeFind } from "./find.ts";
import { executeGrep } from "./grep.ts";
import { executeLs } from "./ls.ts";
import { executeRead } from "./read.ts";
import { executeWrite } from "./write.ts";

type PiBashStreamEvent =
  | { readonly type: "data"; readonly text: string }
  | { readonly type: "done"; readonly text: string };

export function piFs(cwd: string) {
  return {
    read: (input: Parameters<typeof executeRead>[1], { signal }: RpcContext) =>
      executeRead(cwd, input, signal),
    write: (input: Parameters<typeof executeWrite>[1], { signal }: RpcContext) =>
      executeWrite(cwd, input, signal),
    edit: (input: Parameters<typeof executeEdit>[1], { signal }: RpcContext) =>
      executeEdit(cwd, input, signal),
    grep: (input: Parameters<typeof executeGrep>[1], { signal }: RpcContext) =>
      executeGrep(cwd, input, signal),
    find: (input: Parameters<typeof executeFind>[1], { signal }: RpcContext) =>
      executeFind(cwd, input, signal),
    ls: (input: Parameters<typeof executeLs>[1], { signal }: RpcContext) =>
      executeLs(cwd, input, signal),
  };
}

export function piBash(cwd: string) {
  return {
    exec: (input: Parameters<typeof executeBash>[1], { signal }: StreamContext) =>
      pushStream<PiBashStreamEvent>(async (push) => {
        const result = await runLocalBash(input.command, cwd, {
          signal: signal ?? new AbortController().signal,
          timeout: input.timeout,
          env: input.env,
          reportOutput: (text) => push({ type: "data", text }),
        });
        push({ type: "done", text: formatBashResultText(result, input.timeout) });
      }),
  };
}

export function setup(): void {
  useExecutorSession(() => {
    const cwd = optionalInject(CwdService)?.cwd ?? process.cwd();
    inject(RpcServerService).useHandlers("pi-fs", piFs(cwd));
    inject(StreamServerService).useHandlers("pi-bash", piBash(cwd));
  });
}

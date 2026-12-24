import { CwdService } from "@harness/cwd";
import { inject, optionalInject } from "@harness/di";
import { useExecutorSession } from "@harness/executor-runtime";
import { pushStream, StreamServerService, type StreamContext } from "@harness/stream";
import { executeBash, formatBashResultText, runLocalBash } from "./bash.ts";

type PiBashStreamEvent =
  | { readonly type: "data"; readonly text: string }
  | { readonly type: "done"; readonly text: string };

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
    inject(StreamServerService).useHandlers("pi-bash", piBash(cwd));
  });
}

import { CwdService } from "@harness/cwd";
import { inject, optionalInject } from "@harness/di";
import { useExecutorSession } from "@harness/executor-runtime";
import { pushStream, StreamServerService, type StreamContext } from "@harness/stream";
import { runBash, type BashResult } from "./bash.ts";

export type TheBashStreamEvent =
  | { readonly type: "data"; readonly text: string }
  | { readonly type: "done"; readonly result: BashResult };

export interface TheBashInput {
  readonly command: string;
  readonly timeout?: number;
  readonly env?: Readonly<Record<string, string>>;
}

export function theBash(cwd: string) {
  return {
    exec: (input: TheBashInput, { signal }: StreamContext) =>
      pushStream<TheBashStreamEvent>(async (push) => {
        const result = await runBash(input.command, cwd, {
          signal: signal ?? new AbortController().signal,
          timeoutMs: input.timeout,
          env: input.env,
          reportOutput: (text) => push({ type: "data", text }),
        });
        push({ type: "done", result });
      }),
  };
}

export function setup(): void {
  useExecutorSession(() => {
    const cwd = optionalInject(CwdService)?.cwd ?? process.cwd();
    inject(StreamServerService).useHandlers("the-bash", theBash(cwd));
  });
}

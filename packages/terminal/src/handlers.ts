import { inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { StreamServerService } from "@harness/stream";
import { TerminalRpcContract, TerminalStreamContract, type TerminalEvent } from "./contract.ts";
import { TerminalService } from "./index.ts";

export function useTerminalHandlers(): void {
  const terminals = inject(TerminalService);
  const { endpoints } = TerminalRpcContract;
  inject(RpcServerService).useHandlers(TerminalRpcContract, {
    list: () => terminals.list(),
    create: (input) => terminals.create(endpoints.create.input.parse(input)),
    write: (input) => {
      const { id, data } = endpoints.write.input.parse(input);
      const terminal = terminals.get(id);
      if (!terminal || terminal.exited) return false;
      terminals.write(id, data);
      return true;
    },
    resize: (input) => {
      const { id, cols, rows } = endpoints.resize.input.parse(input);
      terminals.resize(id, cols, rows);
    },
    kill: (input) => terminals.kill(endpoints.kill.input.parse(input).id),
  });

  inject(StreamServerService).useHandlers(TerminalStreamContract, {
    events: async function* (input, { signal }) {
      if (signal?.aborted) return;
      const { id } = TerminalStreamContract.endpoints.events.input.parse(input);
      const queue: TerminalEvent[] = [];
      let wake: (() => void) | undefined;
      const enqueue = (event: TerminalEvent) => {
        queue.push(event);
        wake?.();
      };
      const attachment = terminals.attach(id, {
        onData: (data) => enqueue({ type: "data", data }),
        onExit: (exitCode) => enqueue({ type: "exit", exitCode }),
        onResize: (cols, rows) => enqueue({ type: "resize", cols, rows }),
        onStateChange: (state) => enqueue({ type: "state", state }),
        onClose: () => enqueue({ type: "removed" }),
      });
      if (!attachment) {
        yield { type: "missing" };
        return;
      }
      const onAbort = () => wake?.();
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        yield { type: "snapshot", ...attachment.snapshot };
        while (!signal?.aborted) {
          const event = queue.shift();
          if (!event) {
            await new Promise<void>((resolve) => (wake = resolve));
            wake = undefined;
            continue;
          }
          yield event;
          if (event.type === "removed") return;
        }
      } finally {
        signal?.removeEventListener("abort", onAbort);
        attachment.detach();
      }
    },
  });
}

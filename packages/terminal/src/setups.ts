import { defineSetup, inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { StreamServerService } from "@harness/stream";
import { TerminalRpcContract, TerminalStreamContract } from "./contract.ts";
import { TerminalService } from "./index.ts";

export const useTerminalRpcHandlers = defineSetup(() => {
  const terminals = inject(TerminalService);
  const { endpoints } = TerminalRpcContract;
  inject(RpcServerService).useHandlers(TerminalRpcContract, {
    list: () => terminals.list(),
    ensureDefault: (input) => terminals.ensureDefault(endpoints.ensureDefault.input.parse(input)),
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
});

export const useTerminalStreamHandlers = defineSetup(() => {
  const terminals = inject(TerminalService);
  const { events } = TerminalStreamContract.endpoints;
  inject(StreamServerService).useHandlers(TerminalStreamContract, {
    events: (input, { signal }: { signal?: AbortSignal }) =>
      terminals.streamEvents(events.input.parse(input).id, signal),
  });
});

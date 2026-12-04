import { inject, useServices } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionCatalog } from "@harness/session-catalog";
import { SessionManager } from "./index.ts";
import { SessionTitleService } from "@harness/session-title";
import { StateSyncServerService } from "@harness/state-sync";
import { StreamServerService } from "@harness/stream";
import { ServerTransport } from "@harness/transport";
import { SessionsRpcContract, SessionsStateSyncContract } from "./contract.ts";

export function useSessionsHandlers(): void {
  const sessions = inject(SessionCatalog);
  const manager = inject(SessionManager);
  const { create, rename, setMeta, pin, unpin, remove } = SessionsRpcContract.endpoints;
  inject(StateSyncServerService).useHandlers(SessionsStateSyncContract, {
    items: () => sessions.host,
  });
  // RpcServerService does not validate input, and a rejected catalog row would stall later writes.
  inject(RpcServerService).useHandlers(SessionsRpcContract, {
    create: (input) => void sessions.create({ ...create.input.parse(input), draft: true }),
    rename: (input) => {
      const { id, title } = rename.input.parse(input);
      const sessionTitle = manager.get(id)?.getOptional(SessionTitleService);
      if (sessionTitle) sessionTitle.rename(title);
      else sessions.rename(id, title);
    },
    setMeta: (input) => {
      const { id, meta } = setMeta.input.parse(input);
      sessions.setMeta(id, meta);
    },
    pin: (input) => sessions.pin(pin.input.parse(input).id),
    unpin: (input) => sessions.unpin(unpin.input.parse(input).id),
    remove: (input) => sessions.remove(remove.input.parse(input).id),
  });

  // Calls scoped to a session id reach the handlers registered in that session's scope.
  const transport = inject(ServerTransport);
  manager.useSessionSetup(({ id }) =>
    useServices([
      [ServerTransport, transport.childScope(id)],
      RpcServerService,
      StreamServerService,
      StateSyncServerService,
    ]),
  );
}

import { defineSetup, inject, optionalInject, useServices } from "@harness/di";
import { LinkedTree } from "@harness/linked-tree";
import { RpcServerService } from "@harness/rpc";
import { StateSyncServerService } from "@harness/state-sync";
import { StreamServerService } from "@harness/stream";
import { ServerTransport } from "@harness/transport";
import { SessionsRpcContract, SessionsStateSyncContract } from "./contract.ts";
import { SessionManager } from "./index.ts";

export const useSessionsStateSyncHandlers = defineSetup(() => {
  const host = inject(SessionManager).host;
  inject(StateSyncServerService).useHandlers(SessionsStateSyncContract, {
    items: () => host,
  });
});

export const useSessionsRpcHandlers = defineSetup(() => {
  const manager = inject(SessionManager);
  const { create, remove, undraft } = SessionsRpcContract.endpoints;
  inject(RpcServerService).useHandlers(SessionsRpcContract, {
    create: async (input) => {
      await manager.create(create.input.parse(input));
    },
    remove: (input) => manager.remove(remove.input.parse(input).id),
    undraft: (input) => manager.undraft(undraft.input.parse(input).id),
  });
});

export const useSessionTransportSetupHook = defineSetup(() => {
  const transport = inject(ServerTransport);
  inject(SessionManager).hooks.setup.use(({ id }, next) => {
    useServices([
      [ServerTransport, transport.childScope(id)],
      RpcServerService,
      StreamServerService,
      StateSyncServerService,
    ]);
    next();
  });
});

export const useSessionBranchRemoveHook = defineSetup(() => {
  const tree = optionalInject(LinkedTree);
  optionalInject(SessionManager)?.hooks.remove.use((id, next) => {
    tree?.deleteBranch(`session:${id}`);
    next();
  });
});

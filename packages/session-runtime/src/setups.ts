import { useAccessGuard, useRequestAccess } from "@harness/access";
import { defineSetup, inject, optionalInject, useServices, useSetup } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionArchiveService } from "@harness/session-archive";
import { SessionManager } from "@harness/session-manager";
import { SessionAccessResource, SessionReadCapability } from "@harness/session-manager/access";
import { StateSyncServerService } from "@harness/state-sync";
import { StreamServerService } from "@harness/stream";
import { ServerTransport } from "@harness/transport";
import { SessionRuntimeRpcContract } from "./contract.ts";
import { SessionRuntime, SessionRuntimeManager } from "./index.ts";

export const useSessionRuntimeCreateHook = defineSetup(() => {
  const sessions = inject(SessionManager);
  const runtimes = inject(SessionRuntimeManager);
  sessions.hooks.create.use(async (id, next) => {
    await next(id);
    await runtimes.activate(id);
  });
});

export const useSessionRuntimeArchiveHook = defineSetup(() => {
  const archive = optionalInject(SessionArchiveService);
  const runtimes = inject(SessionRuntimeManager);
  archive?.hooks.archive.use((id, next) => {
    runtimes.dispose(id);
    next();
  });
});

export const useSessionRuntimeRemoveHook = defineSetup(() => {
  const sessions = inject(SessionManager);
  const runtimes = inject(SessionRuntimeManager);
  sessions.hooks.remove.use((id, next) => {
    runtimes.dispose(id);
    next();
  });
});

export const useSessionRuntimeTransportHook = defineSetup(() => {
  const transport = inject(ServerTransport);
  const runtimes = inject(SessionRuntimeManager);
  runtimes.hooks.setup.use(({ id }, next) => {
    useServices([
      [ServerTransport, transport.childScope(id)],
      RpcServerService,
      StreamServerService,
      StateSyncServerService,
    ]);
    useSetup(() => {
      const runtime = inject(SessionRuntime);
      inject(ServerTransport).hooks.dispatch.use(async (_req, nextDispatch) => {
        using _lease = runtime.lease();
        await nextDispatch();
      });
    });
    next();
  });
});

export const useSessionRuntimeRpcHandlers = defineSetup(() => {
  const sessions = inject(SessionManager);
  const runtimes = inject(SessionRuntimeManager);
  const requestAccess = useRequestAccess();
  const { activate } = SessionRuntimeRpcContract.endpoints;
  useAccessGuard(activate.route, () => true);
  inject(RpcServerService).useHandlers(SessionRuntimeRpcContract, {
    activate: async (input, ctx) => {
      const { id } = activate.input.parse(input);
      requestAccess(ctx.meta).assert(
        SessionReadCapability.create(),
        SessionAccessResource.create({ sessionId: id }),
      );
      if (await sessions.exists(id)) {
        await runtimes.activate(id);
      }
    },
  });
});

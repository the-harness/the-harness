import { defineSetup, inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionManager } from "@harness/session-manager";
import { StateSyncServerService } from "@harness/state-sync";
import { SessionArchiveService } from "./service.ts";
import { SessionArchiveRpcContract, SessionArchiveStateSyncContract } from "./types.ts";

export const useSessionArchiveManagerArchiveHook = defineSetup(() => {
  const archive = inject(SessionArchiveService);
  inject(SessionManager).hooks.archive.use((_id, next) => {
    void archive.refresh();
    return next();
  });
});

export const useSessionArchiveManagerUnarchiveHook = defineSetup(() => {
  const archive = inject(SessionArchiveService);
  inject(SessionManager).hooks.unarchive.use((_id, next) => {
    void archive.refresh();
    return next();
  });
});

export const useSessionArchiveManagerRemoveHook = defineSetup(() => {
  const archive = inject(SessionArchiveService);
  inject(SessionManager).hooks.remove.use((_id, next) => {
    void archive.refresh();
    return next();
  });
});

export const useSessionArchiveStateSyncHandlers = defineSetup(() => {
  const archive = inject(SessionArchiveService);
  inject(StateSyncServerService).useHandlers(SessionArchiveStateSyncContract, {
    items: () => {
      void archive.refresh();
      return archive.host;
    },
  });
});

export const useSessionArchiveRpcHandlers = defineSetup(() => {
  const archive = inject(SessionArchiveService);
  const { archive: archiveEp, unarchive, remove } = SessionArchiveRpcContract.endpoints;
  inject(RpcServerService).useHandlers(SessionArchiveRpcContract, {
    archive: (input) => archive.archive(archiveEp.input.parse(input).id),
    unarchive: (input) => archive.unarchive(unarchive.input.parse(input).id),
    remove: (input) => archive.remove(remove.input.parse(input).id),
  });
});

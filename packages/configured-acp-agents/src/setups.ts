import { AcpModeField } from "@harness/acp-coding-agent/types";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionDigestStore } from "@harness/session-digest";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { computed } from "reactivity";
import { resolveAcpCatalog } from "./catalog.ts";
import { AcpAgentsContract, AcpAgentsStateSyncContract } from "./contract.ts";
import { fetchAcpQuota } from "./quota.ts";
import { ConfiguredAcpAgents } from "./service.ts";

export const useAcpAgentStateSyncHandlers = defineSetup(() => {
  const configured = inject(ConfiguredAcpAgents);
  const revision = new SyncedValueHost<string>(
    computed(() => configured.agents.value.map((a) => `${a.id}:${a.revision}`).join("|")),
  );
  inject(StateSyncServerService).useHandlers(AcpAgentsStateSyncContract, {
    revision: () => revision,
  });
});

export const useAcpAgentRpcHandlers = defineSetup(() => {
  const configured = inject(ConfiguredAcpAgents);
  const digestStore = optionalInject(SessionDigestStore);
  inject(RpcServerService).useHandlers(AcpAgentsContract, {
    list: () => configured.agents.value,
    catalog: () => resolveAcpCatalog(),
    save: (input) => configured.save(input),
    reset: ({ id, revision }) => configured.reset(id, revision),
    remove: ({ id, revision }) => configured.remove(id, revision),
    quota: ({ id }) =>
      fetchAcpQuota(
        id,
        configured.agents.value.find((a) => a.id === id),
      ),
    setMode: ({ sessionId, mode }) => {
      digestStore?.get(sessionId).set(AcpModeField, mode);
    },
  });
});

import {
  AccessDeniedError,
  AccessPolicyService,
  AllAccessCapabilities,
  useAccessGuard,
  type AccessGuard,
} from "@harness/access";
import { defineSetup, inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionManager } from "@harness/session-manager";
import { SessionAccessResource } from "@harness/session-manager/access";
import { StateSyncServerService } from "@harness/state-sync";
import { ExtensibleVariants } from "@harness/variants";
import { WorkspaceCatalog } from "@harness/workspace-catalog";
import { WorkspaceAccessResource } from "@harness/workspace-catalog/access";
import { onScopeDispose } from "reactivity";
import { ShareRpcContract, ShareStateSyncContract } from "./contract.ts";
import { ShareService } from "./service.ts";
import { ShareAccessPrincipal } from "./types.ts";

const canManageShares: AccessGuard = (a) =>
  !ExtensibleVariants.isFallback(a.authority.principal) &&
  !(a.authority.principal instanceof ShareAccessPrincipal) &&
  a.can(AllAccessCapabilities.create());

export const useShareStateSyncHandlers = defineSetup(() => {
  const shares = inject(ShareService);
  const policy = inject(AccessPolicyService);
  useAccessGuard(ShareStateSyncContract.endpoints.items.readRoute, canManageShares);
  inject(StateSyncServerService).useHandlers(ShareStateSyncContract, {
    items: (ctx) => {
      const { authority } = policy.forRequest(ctx.meta);
      return [...shares.shares.values()].filter((item) => policy.covers(authority, item.grants));
    },
  });
});

export const useShareRpcHandlers = defineSetup(() => {
  const shares = inject(ShareService);
  const policy = inject(AccessPolicyService);
  useAccessGuard(
    [
      ShareRpcContract.endpoints.create.route,
      ShareRpcContract.endpoints.update.route,
      ShareRpcContract.endpoints.revoke.route,
    ],
    canManageShares,
  );
  inject(RpcServerService).useHandlers(ShareRpcContract, {
    create: (input, ctx) => {
      const { authority } = policy.forRequest(ctx.meta);
      if (!policy.covers(authority, input.grants)) {
        throw new AccessDeniedError("Issuer authority does not cover requested share grants");
      }
      return shares.create(input);
    },
    update: (input, ctx) => {
      const existing = shares.shares.get(input.id);
      if (!existing) return undefined;
      const { authority } = policy.forRequest(ctx.meta);
      if (!policy.covers(authority, existing.grants)) {
        throw new AccessDeniedError("Issuer authority does not cover target share grants");
      }
      if (input.grants !== undefined && !policy.covers(authority, input.grants)) {
        throw new AccessDeniedError("Issuer authority does not cover requested share grants");
      }
      return shares.update(input);
    },
    revoke: (input, ctx) => {
      const existing = shares.shares.get(input.id);
      if (!existing) return false;
      const { authority } = policy.forRequest(ctx.meta);
      if (!policy.covers(authority, existing.grants)) {
        throw new AccessDeniedError("Issuer authority does not cover target share grants");
      }
      return shares.revoke(input.id);
    },
  });
});

export const useShareRevocationHooks = defineSetup((shares: ShareService) => {
  inject(SessionManager).hooks.remove.use((id, next) => {
    shares.revokeWhere((r) => r.equals(SessionAccessResource.create({ sessionId: id })));
    next();
  });
  const workspaces = inject(WorkspaceCatalog);
  let previousWorkspaceIds = new Set(workspaces.items.map((item) => item.id));
  onScopeDispose(
    workspaces.host.subscribe(() => {
      const currentIds = new Set(workspaces.items.map((item) => item.id));
      for (const id of previousWorkspaceIds) {
        if (!currentIds.has(id)) {
          shares.revokeWhere((r) => r.equals(WorkspaceAccessResource.create({ workspaceId: id })));
        }
      }
      previousWorkspaceIds = currentIds;
    }),
  );
});

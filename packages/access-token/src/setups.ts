import {
  AccessDeniedError,
  AccessPolicyService,
  AllAccessCapabilities,
  useAccessGuard,
  type AccessGuard,
} from "@harness/access";
import { defineSetup, inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { StateSyncServerService } from "@harness/state-sync";
import { ExtensibleVariants } from "@harness/variants";
import { AccessTokensRpcContract, AccessTokensStateSyncContract } from "./contract.ts";
import { AccessTokenService } from "./index.ts";

const canManageAccessTokens: AccessGuard = (a) =>
  !ExtensibleVariants.isFallback(a.authority.principal) && a.can(AllAccessCapabilities.create());

export const useAccessTokensStateSyncHandlers = defineSetup(() => {
  const tokens = inject(AccessTokenService);
  const policy = inject(AccessPolicyService);
  useAccessGuard(AccessTokensStateSyncContract.endpoints.items.readRoute, canManageAccessTokens);
  inject(StateSyncServerService).useHandlers(AccessTokensStateSyncContract, {
    items: (ctx) => {
      const { authority } = policy.forRequest(ctx.meta);
      return [...tokens.tokens.values()].filter((item) => policy.covers(authority, item.grants));
    },
  });
});

export const useAccessTokensRpcHandlers = defineSetup(() => {
  const tokens = inject(AccessTokenService);
  const policy = inject(AccessPolicyService);
  useAccessGuard(
    [
      AccessTokensRpcContract.endpoints.create.route,
      AccessTokensRpcContract.endpoints.revoke.route,
    ],
    canManageAccessTokens,
  );
  inject(RpcServerService).useHandlers(AccessTokensRpcContract, {
    create: (input, ctx) => {
      const { authority } = policy.forRequest(ctx.meta);
      if (!policy.covers(authority, input.grants)) {
        throw new AccessDeniedError(
          "Issuer authority does not cover requested access token grants",
        );
      }
      return tokens.create(input);
    },
    revoke: (input, ctx) => {
      const existing = tokens.tokens.get(input.id);
      if (!existing) return false;
      const { authority } = policy.forRequest(ctx.meta);
      if (!policy.covers(authority, existing.grants)) {
        throw new AccessDeniedError("Issuer authority does not cover target access token grants");
      }
      return tokens.revoke(input.id);
    },
  });
});

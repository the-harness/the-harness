import { defineSetup, inject } from "@harness/di";
import { StateSyncServerService } from "@harness/state-sync";
import { ServerTransport } from "@harness/transport";
import { effectScope, watch } from "reactivity";
import { AccessStateSyncContract } from "./contract.ts";
import {
  AccessAuthority,
  AccessDeniedError,
  AccessPolicyService,
  transportAuthorityField,
} from "./index.ts";

export const useTransportAccessMiddleware = defineSetup(() => {
  const policy = inject(AccessPolicyService);
  const transport = inject(ServerTransport);

  transport.hooks.dispatch.use(async (req, next) => {
    let initialAllowed = false;
    try {
      initialAllowed = policy.evaluateTransportRequest(req) === true;
    } catch {
      initialAllowed = false;
    }
    if (!initialAllowed) {
      throw new AccessDeniedError(`access denied for route "${req.route}"`);
    }

    const guardAc = new AbortController();
    const onCallerAbort = () => guardAc.abort(req.signal.reason);
    if (req.signal.aborted) {
      onCallerAbort();
    } else {
      req.signal.addEventListener("abort", onCallerAbort, { once: true });
    }

    const watchScope = effectScope(true);
    try {
      watchScope.run(() => {
        watch(
          () => {
            try {
              return policy.evaluateTransportRequest(req) === true;
            } catch {
              return false;
            }
          },
          (allowed) => {
            if (!allowed && !guardAc.signal.aborted) {
              guardAc.abort(new AccessDeniedError(`access denied for route "${req.route}"`));
            }
          },
          { flush: "sync" },
        );
      });
      await next({ ...req, signal: guardAc.signal });
    } finally {
      watchScope.stop();
      req.signal.removeEventListener("abort", onCallerAbort);
    }
  });
});

export const useAccessStateSyncHandlers = defineSetup(() => {
  const policy = inject(AccessPolicyService);
  const stateSync = inject(StateSyncServerService);

  policy.useGuard(AccessStateSyncContract.endpoints.authority.readRoute, () => true);
  stateSync.useHandlers(AccessStateSyncContract, {
    authority: (ctx) => ctx.meta.get(transportAuthorityField) ?? AccessAuthority.none(),
  });
});

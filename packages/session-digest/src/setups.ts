import { AsyncLocalStorage } from "node:async_hooks";
import {
  AccessDeniedError,
  AccessPolicyService,
  AllAccessCapabilities,
  AnonymousAccessPrincipal,
  OwnerAccessPrincipal,
  useAccessGuard,
  useRequestAccess,
  type AccessPrincipal,
  type AccessResource,
  type RequestAccess,
} from "@harness/access";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { OsFsPath } from "@harness/fs";
import { FsAccessResource, FsReadCapability } from "@harness/fs/access";
import { RpcServerService } from "@harness/rpc";
import { SessionManager, type SessionId } from "@harness/session-manager";
import {
  SessionAccessResource,
  SessionCreateCapability,
  SessionCreatorAccessConstraint,
  SessionReadCapability,
} from "@harness/session-manager/access";
import { SessionsRpcContract } from "@harness/session-manager/contract";
import { StateSyncServerService } from "@harness/state-sync";
import { ServerTransport, type TransportRequest } from "@harness/transport";
import { deserializeValue, ExtensibleVariants, serializeValue } from "@harness/variants";
import { WorkspaceCatalog } from "@harness/workspace-catalog";
import { WorkspaceAccessResource } from "@harness/workspace-catalog/access";
import { sessionCreatorPrincipalField } from "./access.ts";
import { SessionDigestRpcContract, SessionDigestStateSyncContract } from "./contract.ts";
import { SessionDigestStore } from "./index.ts";
import { SessionOriginField, sessionUpdatedAtField, sessionWorkspaceIdField } from "./types.ts";

const WORKSPACE_ROOTS_FIELD_KEY = "core:ui-workspace:workspaceRoots";

function projectDigestEntry(
  access: RequestAccess,
  raw: Record<string, unknown>,
): Record<string, unknown> {
  if (!(WORKSPACE_ROOTS_FIELD_KEY in raw)) return raw;
  const hydrated = deserializeValue(raw[WORKSPACE_ROOTS_FIELD_KEY]);
  if (!Array.isArray(hydrated)) {
    const { [WORKSPACE_ROOTS_FIELD_KEY]: _, ...rest } = raw;
    return rest;
  }
  const readCap = FsReadCapability.create();
  const allowedRoots = hydrated.filter(
    (entry): entry is OsFsPath =>
      entry instanceof OsFsPath &&
      !ExtensibleVariants.isFallback(entry) &&
      access.can(readCap, FsAccessResource.create({ path: entry })),
  );
  if (allowedRoots.length === hydrated.length) return raw;
  const { [WORKSPACE_ROOTS_FIELD_KEY]: _, ...rest } = raw;
  if (allowedRoots.length === 0) return rest;
  return {
    ...rest,
    [WORKSPACE_ROOTS_FIELD_KEY]: serializeValue(allowedRoots),
  };
}

export const useSessionDigestStateSyncHandlers = defineSetup(() => {
  const host = inject(SessionDigestStore).host;
  const requestAccess = useRequestAccess();
  useAccessGuard(SessionDigestStateSyncContract.endpoints.digests.readRoute, () => true);
  inject(StateSyncServerService).useHandlers(SessionDigestStateSyncContract, {
    digests: ({ meta }) => {
      const access = requestAccess(meta);
      if (access.can(AllAccessCapabilities.create())) return host;
      const filtered = new Map<string, Record<string, unknown>>();
      for (const [id, raw] of host.items) {
        if (
          !access.can(
            SessionReadCapability.create(),
            SessionAccessResource.create({ sessionId: id as SessionId }),
          )
        ) {
          continue;
        }
        filtered.set(id, projectDigestEntry(access, raw));
      }
      return filtered;
    },
  });
});

export const useSessionDigestRpcHandlers = defineSetup(() => {
  const digestStore = inject(SessionDigestStore);
  const sessions = optionalInject(SessionManager);
  const requestAccess = useRequestAccess();
  const { init } = SessionDigestRpcContract.endpoints;
  useAccessGuard(init.route, () => true);
  inject(RpcServerService).useHandlers(SessionDigestRpcContract, {
    init: (input, ctx) => {
      const { id, workspaceId } = init.input.parse(input);
      const access = requestAccess(ctx.meta);
      access.assert(
        SessionCreateCapability.create(),
        WorkspaceAccessResource.create({ workspaceId }),
      );
      const existing = digestStore.digests.get(id);
      if (
        sessions?.sessions.has(id) ||
        sessions?.parentOf(id) !== undefined ||
        existing?.has(sessionWorkspaceIdField) ||
        existing?.has(sessionCreatorPrincipalField)
      ) {
        throw new AccessDeniedError("session already exists");
      }
      digestStore.initSession(id, workspaceId);
      const caller = access.authority.principal;
      if (!(caller instanceof OwnerAccessPrincipal)) {
        digestStore.get(id).set(sessionCreatorPrincipalField, caller);
      }
    },
  });
});

export const useSessionDigestRemoveHook = defineSetup(() => {
  const digestStore = inject(SessionDigestStore);
  optionalInject(SessionManager)?.hooks.remove.use((id, next) => {
    digestStore.delete(id);
    next();
  });
});

export const useSessionDigestUndraftHook = defineSetup(() => {
  const digestStore = inject(SessionDigestStore);
  const workspaces = optionalInject(WorkspaceCatalog);
  inject(SessionManager).hooks.undraft.use((id, next) => {
    const digest = digestStore.digests.get(id);
    const workspaceId = digest?.get(sessionWorkspaceIdField);
    if (workspaceId !== undefined && workspaces && !workspaces.resolveBinding(workspaceId)) {
      throw new Error(`Workspace ${workspaceId} is unavailable.`);
    }
    next();
    digest?.set(sessionUpdatedAtField, Date.now());
  });
});

export const useSessionAccessHooks = defineSetup(() => {
  const policy = inject(AccessPolicyService);
  const digests = inject(SessionDigestStore);
  const sessions = optionalInject(SessionManager);
  const activeRequest = new AsyncLocalStorage<TransportRequest>();
  const checkedCreateRequests = new WeakSet<TransportRequest>();

  optionalInject(ServerTransport)?.hooks.dispatch.use((req, next) =>
    activeRequest.run(req, () => next(req)),
  );

  sessions?.hooks.setup.use(({ id }, next) => {
    const req = activeRequest.getStore();
    if (req !== undefined) {
      const caller = policy.forRequest(req.meta).authority.principal;
      const existingDigest = digests.digests.get(id);
      const existingCreator = existingDigest?.get(sessionCreatorPrincipalField);
      if (
        existingCreator === undefined &&
        !(caller instanceof OwnerAccessPrincipal) &&
        existingDigest?.get(SessionOriginField)?.inheritsParentAccess() !== true
      ) {
        digests.get(id).set(sessionCreatorPrincipalField, caller);
      }
    }
    next();
  });

  policy.hooks.parents.use((resource, next) => {
    const base = next();
    if (!(resource instanceof SessionAccessResource) || ExtensibleVariants.isFallback(resource)) {
      return base;
    }
    const digest = digests.digests.get(resource.sessionId);
    const req = activeRequest.getStore();
    if (
      req?.route === SessionsRpcContract.endpoints.create.route &&
      !checkedCreateRequests.has(req)
    ) {
      checkedCreateRequests.add(req);
      if (!sessions?.sessions.has(resource.sessionId)) {
        const existingCreator = digest?.get(sessionCreatorPrincipalField);
        if (existingCreator !== undefined) {
          const caller = policy.forRequest(req.meta).authority.principal;
          if (!caller.equals(existingCreator)) {
            throw new AccessDeniedError("session creator mismatch");
          }
        }
      }
    }
    const extra: AccessResource[] = [];
    const workspaceId = digest?.get(sessionWorkspaceIdField);
    if (workspaceId !== undefined) {
      extra.push(WorkspaceAccessResource.create({ workspaceId }));
    }
    const parentId = sessions?.parentOf(resource.sessionId);
    const origin = digest?.get(SessionOriginField);
    if (parentId !== undefined && origin?.inheritsParentAccess() === true) {
      extra.push(SessionAccessResource.create({ sessionId: parentId }));
    }
    return extra.length > 0 ? [...base, ...extra] : base;
  });

  policy.hooks.constraint.use((check, next) => {
    if (!(check.constraint instanceof SessionCreatorAccessConstraint)) {
      return next();
    }
    if (ExtensibleVariants.isFallback(check.constraint)) {
      return false;
    }
    const caller = check.ctx.authority.principal;
    if (caller instanceof AnonymousAccessPrincipal || ExtensibleVariants.isFallback(caller)) {
      return false;
    }
    const target = check.ctx.resource;
    if (!(target instanceof SessionAccessResource) || ExtensibleVariants.isFallback(target)) {
      return false;
    }

    let curId: SessionId | undefined = target.sessionId;
    const visited = new Set<SessionId>();
    let creator: AccessPrincipal | undefined;
    while (curId !== undefined && !visited.has(curId)) {
      visited.add(curId);
      const digest = digests.digests.get(curId);
      creator = digest?.get(sessionCreatorPrincipalField);
      if (creator !== undefined) break;
      const origin = digest?.get(SessionOriginField);
      if (origin?.inheritsParentAccess() !== true) break;
      curId = sessions?.parentOf(curId);
    }

    return (
      creator !== undefined && !ExtensibleVariants.isFallback(creator) && caller.equals(creator)
    );
  });
});

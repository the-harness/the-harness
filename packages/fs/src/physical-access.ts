import {
  AccessCapability,
  AccessDeniedError,
  AllAccessCapabilities,
  type RequestAccess,
} from "@harness/access";
import { ExtensibleVariants } from "@harness/variants";
import { FsAccessResource } from "./access.ts";
import { FsError, FsNotFoundError, FsUnsupportedError } from "./errors.ts";
import { FsPath, OsFsPath } from "./path.ts";
import type { FsService } from "./service.ts";

async function resolveDeepestOsRealpath(
  fs: FsService,
  start: OsFsPath,
  signal?: AbortSignal,
): Promise<OsFsPath> {
  const trailing: string[] = [];
  let cursor = start;
  while (true) {
    signal?.throwIfAborted();
    try {
      const resolved = await fs.realpath(cursor, signal);
      signal?.throwIfAborted();
      if (!(resolved instanceof OsFsPath) || !OsFsPath.schema().safeParse(resolved).success) {
        throw new AccessDeniedError("resolved realpath is not a valid OsFsPath");
      }
      return trailing.length === 0 ? resolved : resolved.join(...trailing.reverse());
    } catch (error) {
      if (signal?.aborted) throw error;
      if (error instanceof AccessDeniedError) throw error;
      if (error instanceof FsError && error.reason instanceof FsNotFoundError) {
        let existsAsBrokenLink = false;
        try {
          await fs.stat(cursor, signal);
          existsAsBrokenLink = true;
        } catch (statError) {
          if (signal?.aborted) throw statError;
          if (!(statError instanceof FsError && statError.reason instanceof FsNotFoundError)) {
            throw new AccessDeniedError("unable to verify physical path");
          }
        }
        if (existsAsBrokenLink) {
          throw new AccessDeniedError("dangling or unresolvable symbolic link");
        }
        const parent = cursor.join("..");
        if (parent.equals(cursor)) {
          throw new AccessDeniedError("unable to resolve physical root");
        }
        trailing.push(cursor.basename);
        cursor = parent;
        continue;
      }
      throw new AccessDeniedError("unable to verify physical path");
    }
  }
}

export async function resolvePhysicalFsPath(
  fs: FsService,
  target: FsPath,
  options?: { readonly parentOnly?: boolean; readonly signal?: AbortSignal },
): Promise<FsPath> {
  options?.signal?.throwIfAborted();
  if (target instanceof OsFsPath) {
    if (!OsFsPath.schema().safeParse(target).success) {
      throw new AccessDeniedError("invalid OsFsPath");
    }
    if (options?.parentOnly) {
      const parent = target.join("..");
      if (parent.equals(target)) {
        throw new AccessDeniedError("cannot mutate filesystem root");
      }
      return (await resolveDeepestOsRealpath(fs, parent, options.signal)).join(target.basename);
    }
    return await resolveDeepestOsRealpath(fs, target, options?.signal);
  }
  if (!(target instanceof FsPath) || ExtensibleVariants.isFallback(target)) {
    throw new AccessDeniedError("invalid FsPath");
  }
  try {
    return await fs.realpath(target, options?.signal);
  } catch (error) {
    if (options?.signal?.aborted) throw error;
    if (error instanceof FsError && error.reason instanceof FsUnsupportedError) {
      return target;
    }
    throw new AccessDeniedError("unable to verify physical path");
  }
}

export function canPhysicalFsPath(
  access: RequestAccess,
  capability: AccessCapability,
  physicalPath: FsPath,
  realAnchorCache?: ReadonlyMap<string, OsFsPath>,
): boolean {
  if (access.can(capability, FsAccessResource.create({ path: physicalPath }))) {
    return true;
  }
  if (physicalPath instanceof OsFsPath && realAnchorCache) {
    const osPathSchema = OsFsPath.schema();
    for (const grant of access.authority.grants) {
      if (ExtensibleVariants.isFallback(grant) || grant.path.length !== 1) continue;
      const anchor = grant.path[0]!;
      if (!(anchor instanceof FsAccessResource) || ExtensibleVariants.isFallback(anchor)) continue;
      const anchorPath = anchor.path;
      if (!(anchorPath instanceof OsFsPath) || !osPathSchema.safeParse(anchorPath).success) {
        continue;
      }
      const realAnchor = realAnchorCache.get(anchorPath.key);
      if (!realAnchor) continue;
      const rel = physicalPath.relativeTo(realAnchor);
      if (rel === undefined) continue;
      const mapped = rel === "" ? anchorPath : anchorPath.join(rel);
      if (access.can(capability, FsAccessResource.create({ path: mapped }))) {
        return true;
      }
    }
  }
  return false;
}

export async function warmAuthorityFsAnchors(
  fs: FsService,
  access: RequestAccess,
  target: FsPath,
  cache: Map<string, OsFsPath>,
  signal?: AbortSignal,
): Promise<void> {
  if (!(target instanceof OsFsPath)) return;
  const osPathSchema = OsFsPath.schema();
  for (const grant of access.authority.grants) {
    if (ExtensibleVariants.isFallback(grant) || grant.path.length !== 1) continue;
    const anchor = grant.path[0]!;
    if (!(anchor instanceof FsAccessResource) || ExtensibleVariants.isFallback(anchor)) continue;
    const anchorPath = anchor.path;
    if (
      !(anchorPath instanceof OsFsPath) ||
      !osPathSchema.safeParse(anchorPath).success ||
      anchorPath.harnessId !== target.harnessId ||
      anchorPath.executorId !== target.executorId ||
      cache.has(anchorPath.key)
    ) {
      continue;
    }
    const real = await fs.realpath(anchorPath, signal).catch((error) => {
      if (signal?.aborted) throw error;
      return undefined;
    });
    if (real instanceof OsFsPath) {
      cache.set(anchorPath.key, real);
    }
  }
}

export async function assertFsPathAccess(
  fs: FsService,
  access: RequestAccess,
  capability: AccessCapability,
  target: FsPath,
  options?: {
    readonly entryMutation?: boolean;
    readonly signal?: AbortSignal;
    readonly realAnchorCache?: Map<string, OsFsPath>;
  },
): Promise<FsPath> {
  if (access.can(AllAccessCapabilities.create())) {
    return target;
  }
  if (options?.realAnchorCache) {
    await warmAuthorityFsAnchors(fs, access, target, options.realAnchorCache, options.signal);
  }
  if (options?.entryMutation && target instanceof OsFsPath) {
    if (!OsFsPath.schema().safeParse(target).success) {
      throw new AccessDeniedError("invalid OsFsPath");
    }
    const parent = target.join("..");
    if (parent.equals(target)) {
      throw new AccessDeniedError("cannot mutate filesystem root");
    }
    const realParent = (await resolvePhysicalFsPath(fs, parent, {
      signal: options.signal,
    })) as OsFsPath;
    const realEntry = realParent.join(target.basename);
    if (
      !canPhysicalFsPath(access, capability, realParent, options.realAnchorCache) ||
      !canPhysicalFsPath(access, capability, realEntry, options.realAnchorCache)
    ) {
      throw new AccessDeniedError("insufficient permissions");
    }
    return realEntry;
  }
  const physicalPath = await resolvePhysicalFsPath(fs, target, { signal: options?.signal });
  if (!canPhysicalFsPath(access, capability, physicalPath, options?.realAnchorCache)) {
    throw new AccessDeniedError("insufficient permissions");
  }
  return physicalPath;
}

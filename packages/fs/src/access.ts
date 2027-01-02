import {
  AccessCapability,
  AccessDeniedError,
  AccessResource,
  AllAccessCapabilities,
  useRequestAccess,
} from "@harness/access";
import { optionalInject } from "@harness/di";
import type { TransportMeta } from "@harness/transport";
import { ExtensibleVariants, variant } from "@harness/variants";
import { FsPath, OsFsPath } from "./path.ts";
import { assertFsPathAccess } from "./physical-access.ts";
import { FsService } from "./service.ts";

@variant("core:fs:resource")
export class FsAccessResource extends AccessResource.withFields({
  path: FsPath.schema(),
}) {

  override equals(other: AccessResource): boolean {
    return (
      other instanceof FsAccessResource &&
      !ExtensibleVariants.isFallback(this) &&
      !ExtensibleVariants.isFallback(other) &&
      this.path instanceof FsPath &&
      other.path instanceof FsPath &&
      !ExtensibleVariants.isFallback(this.path) &&
      !ExtensibleVariants.isFallback(other.path) &&
      this.path.equals(other.path)
    );
  }

  override parents(): readonly AccessResource[] {
    if (
      !ExtensibleVariants.isFallback(this) &&
      this.path instanceof OsFsPath &&
      OsFsPath.schema().safeParse(this.path).success
    ) {
      const parent = this.path.join("..");
      return parent.equals(this.path) ? [] : [FsAccessResource.create({ path: parent })];
    }
    return [];
  }
}

@variant("core:fs:cap:read")
export class FsReadCapability extends AccessCapability {
  override implies(required: AccessCapability): boolean {
    return (
      !ExtensibleVariants.isFallback(this) &&
      !ExtensibleVariants.isFallback(required) &&
      required instanceof FsReadCapability
    );
  }
}

@variant("core:fs:cap:write")
export class FsWriteCapability extends AccessCapability {
  override implies(required: AccessCapability): boolean {
    return (
      !ExtensibleVariants.isFallback(this) &&
      !ExtensibleVariants.isFallback(required) &&
      (required instanceof FsWriteCapability || required instanceof FsReadCapability)
    );
  }
}

export function useFsPathAccess(): (
  meta: TransportMeta,
  capability: AccessCapability,
  target: FsPath,
  options?: { readonly entryMutation?: boolean; readonly signal?: AbortSignal },
) => Promise<void> {
  const fs = optionalInject(FsService);
  const requestAccess = useRequestAccess();
  const realAnchorCache = new Map<string, OsFsPath>();

  return async (meta, capability, target, options) => {
    const access = requestAccess(meta);
    if (access.can(AllAccessCapabilities.create())) {
      return;
    }
    if (!fs) {
      throw new AccessDeniedError("filesystem access verification unavailable");
    }
    await assertFsPathAccess(fs, access, capability, target, {
      entryMutation: options?.entryMutation,
      signal: options?.signal,
      realAnchorCache,
    });
  };
}

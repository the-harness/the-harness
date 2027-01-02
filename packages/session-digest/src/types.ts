import { brandedSchema } from "@harness/brand/zod";
import type { SessionId } from "@harness/session-manager/types";
import { ExtensibleFields, ExtensibleVariants, variant } from "@harness/variants";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { z } from "zod";

export class SessionDigest extends ExtensibleFields {}

// Extensible interface: subclass with @variant "<author>:<package>:<name>" to describe how a session was created.
@variant("core:session-catalog:origin")
export class SessionOrigin extends ExtensibleVariants {
  inheritsParentAccess(): boolean {
    return false;
  }
}

export const SessionOriginField = SessionDigest.defineField(
  "core:session-catalog:origin",
  SessionOrigin.schema(),
);

export const sessionWorkspaceIdField = SessionDigest.defineField(
  "core:session:workspaceId",
  brandedSchema<WorkspaceId>(z.string()),
);

export const sessionParentIdField = SessionDigest.defineField(
  "core:session:parentId",
  brandedSchema<SessionId>(z.string()),
);

export const sessionCreatedAtField = SessionDigest.defineField(
  "core:session:createdAt",
  z.number(),
);

export const sessionUpdatedAtField = SessionDigest.defineField(
  "core:session:updatedAt",
  z.number(),
);

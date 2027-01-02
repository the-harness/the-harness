import { AccessResource } from "@harness/access";
import { ExtensibleVariants, variant } from "@harness/variants";
import { z } from "zod";
import type { WorkspaceId } from "./types.ts";

@variant("core:workspace:resource")
export class WorkspaceAccessResource extends AccessResource.withFields({
  workspaceId: z.custom<WorkspaceId>((v) => typeof v === "string"),
}) {

  override equals(other: AccessResource): boolean {
    return (
      other instanceof WorkspaceAccessResource &&
      !ExtensibleVariants.isFallback(this) &&
      !ExtensibleVariants.isFallback(other) &&
      typeof this.workspaceId === "string" &&
      this.workspaceId.length > 0 &&
      this.workspaceId === other.workspaceId
    );
  }
}

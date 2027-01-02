import { AccessCapability, AccessResource } from "@harness/access";
import { ExtensibleVariants, variant } from "@harness/variants";
import { z } from "zod";

@variant("core:automation:resource")
export class AutomationAccessResource extends AccessResource.withFields({
  automationId: z.string(),
}) {
  override equals(other: AccessResource): boolean {
    return (
      other instanceof AutomationAccessResource &&
      !ExtensibleVariants.isFallback(this) &&
      !ExtensibleVariants.isFallback(other) &&
      this.automationId === other.automationId
    );
  }
}

@variant("core:automation:cap:read")
export class AutomationReadCapability extends AccessCapability {
  override implies(required: AccessCapability): boolean {
    return (
      !ExtensibleVariants.isFallback(this) &&
      !ExtensibleVariants.isFallback(required) &&
      required instanceof AutomationReadCapability
    );
  }
}

@variant("core:automation:cap:manage")
export class AutomationManageCapability extends AccessCapability {
  override implies(required: AccessCapability): boolean {
    return (
      !ExtensibleVariants.isFallback(this) &&
      !ExtensibleVariants.isFallback(required) &&
      (required instanceof AutomationManageCapability ||
        required instanceof AutomationReadCapability)
    );
  }
}

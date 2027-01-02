import { AccessCapability, AccessConstraint, AccessResource } from "@harness/access";
import { ExtensibleVariants, variant } from "@harness/variants";
import { z } from "zod";
import type { SessionId } from "./types.ts";

@variant("core:session:resource")
export class SessionAccessResource extends AccessResource.withFields({
  sessionId: z.custom<SessionId>((v) => typeof v === "string"),
}) {

  override equals(other: AccessResource): boolean {
    return (
      other instanceof SessionAccessResource &&
      !ExtensibleVariants.isFallback(this) &&
      !ExtensibleVariants.isFallback(other) &&
      typeof this.sessionId === "string" &&
      this.sessionId.length > 0 &&
      this.sessionId === other.sessionId
    );
  }
}

@variant("core:session:constraint:creator")
export class SessionCreatorAccessConstraint extends AccessConstraint {
  override covers(_tighter: AccessConstraint): boolean {
    return false;
  }
}

@variant("core:session:cap:read")
export class SessionReadCapability extends AccessCapability {
  override implies(required: AccessCapability): boolean {
    return (
      !ExtensibleVariants.isFallback(this) &&
      !ExtensibleVariants.isFallback(required) &&
      required instanceof SessionReadCapability
    );
  }
}

@variant("core:session:cap:prompt")
export class SessionPromptCapability extends AccessCapability {
  override implies(required: AccessCapability): boolean {
    return (
      !ExtensibleVariants.isFallback(this) &&
      !ExtensibleVariants.isFallback(required) &&
      (required instanceof SessionPromptCapability || required instanceof SessionReadCapability)
    );
  }
}

@variant("core:session:cap:control")
export class SessionControlCapability extends AccessCapability {
  override implies(required: AccessCapability): boolean {
    return (
      !ExtensibleVariants.isFallback(this) &&
      !ExtensibleVariants.isFallback(required) &&
      (required instanceof SessionControlCapability ||
        required instanceof SessionPromptCapability ||
        required instanceof SessionReadCapability)
    );
  }
}

@variant("core:session:cap:manage")
export class SessionManageCapability extends AccessCapability {
  override implies(required: AccessCapability): boolean {
    return (
      !ExtensibleVariants.isFallback(this) &&
      !ExtensibleVariants.isFallback(required) &&
      (required instanceof SessionManageCapability ||
        required instanceof SessionControlCapability ||
        required instanceof SessionPromptCapability ||
        required instanceof SessionReadCapability)
    );
  }
}

@variant("core:session:cap:create")
export class SessionCreateCapability extends AccessCapability {
  override implies(required: AccessCapability): boolean {
    return (
      !ExtensibleVariants.isFallback(this) &&
      !ExtensibleVariants.isFallback(required) &&
      required instanceof SessionCreateCapability
    );
  }
}

import { AccessResource } from "@harness/access";
import { ExtensibleVariants, variant } from "@harness/variants";
import { z } from "zod";

@variant("core:gateway:resource:harness")
export class HarnessAccessResource extends AccessResource.withFields({
  harnessId: z.string(),
}) {

  override equals(other: AccessResource): boolean {
    return (
      other instanceof HarnessAccessResource &&
      !ExtensibleVariants.isFallback(this) &&
      !ExtensibleVariants.isFallback(other) &&
      this.harnessId === other.harnessId
    );
  }
}

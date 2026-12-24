import { AccessResource } from "@harness/access";
import { ExtensibleVariants, variant } from "@harness/variants";

@variant("core:gateway:resource:harness")
export class HarnessAccessResource extends AccessResource {
  declare readonly harnessId: string;

  override equals(other: AccessResource): boolean {
    return (
      other instanceof HarnessAccessResource &&
      !ExtensibleVariants.isFallback(this) &&
      !ExtensibleVariants.isFallback(other) &&
      this.harnessId === other.harnessId
    );
  }
}

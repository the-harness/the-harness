import { TabDescriptor } from "@harness/ui-tabs";
import { variant } from "@harness/variants";
import { z } from "zod";

@variant("harness:kimi-plugins:marketplace-details")
export class KimiMarketplaceDetailsTab extends TabDescriptor.withFields({
  entryId: z.string(),
  displayName: z.string(),
}) {

  get key(): string {
    return `kimi-marketplace:${this.entryId}`;
  }

  get defaultTitle(): string {
    return this.displayName;
  }
}

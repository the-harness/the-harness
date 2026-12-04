import { TabDescriptor } from "@harness/ui-workbench";
import { variant } from "@harness/variants";

@variant("harness:kimi-plugins:marketplace-details")
export class KimiMarketplaceDetailsTab extends TabDescriptor {
  declare readonly entryId: string;
  declare readonly displayName: string;

  get key(): string {
    return `kimi-marketplace:${this.entryId}`;
  }

  get defaultTitle(): string {
    return this.displayName;
  }
}

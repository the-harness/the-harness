import { TabDescriptor } from "@harness/ui-tabs";
import { variant } from "@harness/variants";

@variant("harness:extensions-vscode:catalog-details")
export class VscodeCatalogDetailsTab extends TabDescriptor {
  declare readonly extensionId: string;
  declare readonly displayName: string;

  get key(): string {
    return `vscode-catalog:${this.extensionId.toLowerCase()}`;
  }

  get defaultTitle(): string {
    return this.displayName;
  }
}

import { TabDescriptor } from "@harness/ui-workbench";
import { variant } from "@harness/variants";

@variant("harness:ui-extensions:extension-details")
export class ExtensionDetailsTab extends TabDescriptor {
  declare readonly extensionId: string;
  declare readonly name: string;

  get key(): string { return `extension:${this.extensionId}`; }
  get defaultTitle(): string { return this.name; }
}

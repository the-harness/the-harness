import { TabDescriptor } from "@harness/ui-tabs";
import { variant } from "@harness/variants";
import { z } from "zod";

@variant("harness:extensions-vscode:catalog-details")
export class VscodeCatalogDetailsTab extends TabDescriptor.withFields({
  extensionId: z.string(),
  displayName: z.string(),
}) {

  get key(): string {
    return `vscode-catalog:${this.extensionId.toLowerCase()}`;
  }

  get defaultTitle(): string {
    return this.displayName;
  }
}

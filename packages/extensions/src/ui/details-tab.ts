import { TabDescriptor } from "@harness/ui-tabs";
import { variant } from "@harness/variants";
import { z } from "zod";

@variant("harness:ui-extensions:extension-details")
export class ExtensionDetailsTab extends TabDescriptor.withFields({
  extensionId: z.string(),
  name: z.string(),
}) {

  get key(): string { return `extension:${this.extensionId}`; }
  get defaultTitle(): string { return this.name; }
}

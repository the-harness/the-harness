import { TabDescriptor } from "@harness/ui-workbench";
import { variant } from "@harness/variants";

@variant("harness:ui-extensions:plugin-details")
export class PluginDetailsTab extends TabDescriptor {
  declare readonly pluginId: string;
  declare readonly name: string;

  get key(): string { return `extension:${this.pluginId}`; }
  get defaultTitle(): string { return this.name; }
}

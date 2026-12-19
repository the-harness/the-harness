import { ContextUsageBreakdownItem } from "@harness/context-usage/types";
import { variant } from "@harness/variants";

@variant("core:tool-call:tools-context-breakdown")
export class ToolsContextBreakdownItem extends ContextUsageBreakdownItem {
  override get label(): string {
    return "Tools";
  }
}

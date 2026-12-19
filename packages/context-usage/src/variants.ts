import { ExtensibleVariants, variant } from "@harness/variants";
import { z } from "zod";

// Extensible variants: context usage breakdown item
export abstract class ContextUsageBreakdownItem extends ExtensibleVariants<{
  readonly label?: never;
}> {
  declare readonly tokens: number;
  abstract readonly label: string;
}

@variant("core:context-usage:system")
export class SystemContextBreakdownItem extends ContextUsageBreakdownItem {
  override get label(): string {
    return "System";
  }
}

@variant("core:context-usage:messages")
export class MessagesContextBreakdownItem extends ContextUsageBreakdownItem {
  override get label(): string {
    return "Messages";
  }
}

export interface ContextUsage {
  readonly total: number;
  readonly breakdown?: readonly ContextUsageBreakdownItem[];
}

export const ContextUsageSchema: z.ZodType<ContextUsage> = z.object({
  total: z.number(),
  breakdown: z.array(ContextUsageBreakdownItem.schema()).optional(),
});

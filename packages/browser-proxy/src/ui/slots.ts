import { defineUiSlot } from "@harness/ui-di";
import type { BrowserSessionController } from "./session.ts";

export interface BrowserTabSlotProps {
  readonly session: BrowserSessionController;
}

export const BrowserTabToolbarSlot = defineUiSlot<BrowserTabSlotProps>();
export const BrowserTabBannerSlot = defineUiSlot<BrowserTabSlotProps>();

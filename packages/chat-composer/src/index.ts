import type { SerializedVariant } from "@harness/variants";
import { z } from "zod";

export const composerDraftSchema = z.array(
  z.custom<SerializedVariant>((v) => typeof v === "object" && v !== null),
);

import { z } from "zod";

export const notesSettings = [
  "core:notes",
  {
    enabled: z.boolean().default(false),
  },
] as const;

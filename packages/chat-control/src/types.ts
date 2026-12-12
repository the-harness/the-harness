import type { Branded } from "@harness/brand";

export type ChatRunId = Branded<"ChatRunId">;

export interface ChatRunEnd {
  readonly stopReason: "completed" | "aborted" | "error";
  readonly reply?: string;
  readonly error?: string;
}

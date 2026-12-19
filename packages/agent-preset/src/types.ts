import type { Branded } from "@harness/brand";
import { brandedSchema } from "@harness/brand/zod";
import type { ModelId } from "@harness/model";
import { SessionDigest } from "@harness/session-digest/types";
import { z } from "zod";

export type AgentPresetId = Branded<"AgentPresetId">;

export interface AgentPresetIcon {
  readonly src: string;
  readonly monochrome?: boolean;
}

export interface AgentPresetModel {
  readonly id: string;
  readonly name: string;
  readonly provider: string;
  readonly reasoning?: boolean | readonly string[];
  readonly defaultReasoning?: boolean | string;
  readonly contextWindow?: number;
}

export interface AgentPresetMode {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
}

export type ChatPresetMode = AgentPresetMode;

export interface ChatPreset {
  readonly id: AgentPresetId;
  readonly name: string;
  readonly description?: string;
  readonly icon?: AgentPresetIcon;
  readonly modelManaged?: boolean;
  readonly defaultModelId?: ModelId;
  readonly modes?: readonly ChatPresetMode[];
  readonly defaultModeId?: string;
}

export const sessionPresetIdField = SessionDigest.defineField(
  "core:session:presetId",
  brandedSchema<AgentPresetId>(z.string()),
);

import { brand } from "@harness/brand";
import { brandedSchema } from "@harness/brand/zod";
import { Config } from "@harness/config/configuration";
import { z } from "zod";
import type { AgentPresetId } from "./types.ts";

export const DEFAULT_AGENT_PRESET_ID: AgentPresetId = brand<AgentPresetId>("the-agent-preset");

export const DefaultAgentPresetField = Config.defineField(
  "core:agent-preset:default",
  brandedSchema<AgentPresetId>(z.string()).default(DEFAULT_AGENT_PRESET_ID),
);

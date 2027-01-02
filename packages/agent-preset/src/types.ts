import type { Branded } from "@harness/brand";
import { FsPath } from "@harness/fs";
import { SessionDigest } from "@harness/session-digest/types";
import { ExtensibleVariants, variant } from "@harness/variants";

export type AgentPresetId = Branded<"AgentPresetId">;

export interface AgentPresetIcon {
  readonly src: string;
  readonly monochrome?: boolean;
}

export const DEFAULT_AGENT_PRESET_ICON: AgentPresetIcon = {
  src: `data:image/svg+xml,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="currentColor"><rect x="3" y="3" width="10" height="10" rx="2"/></svg>',
  )}`,
  monochrome: true,
};

export interface ChatPreset {
  readonly id: AgentPresetId;
  readonly name: string;
  readonly description: string;
  readonly icon: AgentPresetIcon;
}

/** Extensible variant representing a persistable Agent Preset. */
@variant("core:agent-preset:preset")
export abstract class AgentPreset extends ExtensibleVariants.withFields({
  modulePath: FsPath.schema().optional(),
}) {
  abstract readonly id: AgentPresetId;
  abstract readonly name: string;
  abstract readonly description: string;
  abstract readonly icon: AgentPresetIcon;

  prepare(): void {}
  abstract setup(): void;
}

export function toChatPreset({ id, name, description, icon }: AgentPreset): ChatPreset {
  return { id, name: name || id, description, icon };
}

export const sessionPresetField = SessionDigest.defineField(
  "core:session:preset",
  AgentPreset.schema(),
);

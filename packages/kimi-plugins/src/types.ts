// @unocss-include
import type { HookDefConfig } from "@harness/kimi-external-hooks";
import { ExtensionSource } from "@harness/extensions/types";
import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { variant } from "@harness/variants";
import { z } from "zod";

export const DEFAULT_KIMI_MARKETPLACE_URL = "https://api.kimi.com/coding/v1/plugins/marketplace";

export const PLUGIN_NAME_REGEX =
  /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*(?:@[A-Za-z0-9_-]+)?$/;

export const PLUGIN_SYSTEM_PROMPT_MAX_BYTES = 32 * 1024;
export const PLUGIN_SECTIONS_MAX_BYTES = 64 * 1024;

@variant("harness:kimi-plugins:source")
export class KimiPluginSource extends ExtensionSource {
  declare readonly location: string;
  declare readonly sha256sum?: string;
  declare readonly displayName?: string;
  declare readonly iconUrl?: string;

  label(): string {
    return "Kimi Plugin";
  }

  reference(): string {
    return this.location;
  }

  icon(): string {
    return "i-codicon-extensions";
  }
}

export const KimiMarketplaceEntrySchema = z.object({
  id: z.string().min(1),
  displayName: z.string().min(1),
  source: z.string().min(1),
  version: z.string().optional(),
  description: z.string().optional(),
  shortDescription: z.string().optional(),
  iconUrl: z.string().optional(),
  sha256sum: z.string().optional(),
  platforms: z.array(z.string()).readonly().optional(),
  clients: z.array(z.string()).readonly().optional(),
});

export type KimiMarketplaceEntry = z.infer<typeof KimiMarketplaceEntrySchema>;

export const KimiMarketplaceConfigSchema = z.object({
  marketplaceUrl: z.string(),
  autoUpdate: z.boolean(),
});

export type KimiMarketplaceConfig = z.infer<typeof KimiMarketplaceConfigSchema>;

export const KimiPluginSummarySchema = z.object({
  id: z.string(),
  commandNames: z.array(z.string()).readonly(),
  agentNames: z.array(z.string()).readonly(),
  hooksCount: z.number(),
  mcpServers: z
    .array(
      z.object({
        name: z.string(),
        transport: z.enum(["stdio", "http", "sse"]),
        enabled: z.boolean(),
      }),
    )
    .readonly(),
  hasSystemPrompt: z.boolean(),
  sessionStartSkill: z.string().optional(),
});

export type KimiPluginSummary = z.infer<typeof KimiPluginSummarySchema>;

export const KimiPluginsRpc = defineRpcContract("kimiPlugins", {
  listMarketplace: rpc.call(z.void(), z.array(KimiMarketplaceEntrySchema).readonly()),
  setMarketplaceConfig: rpc.call(KimiMarketplaceConfigSchema.partial(), z.void()),
  checkMarketplaceUpdates: rpc.call(z.void(), z.number()),
  setMcpEnabled: rpc.call(
    z.object({
      pluginId: z.string().min(1),
      serverName: z.string().min(1),
      enabled: z.boolean(),
    }),
    z.void(),
  ),
});

export const KimiPluginsStateSync = defineStateSyncContract("kimiPlugins", {
  summaries: stateSync.value(z.record(z.string(), KimiPluginSummarySchema).readonly()),
  marketplaceConfig: stateSync.value(KimiMarketplaceConfigSchema),
});

export type KimiPluginMcpConfig =
  | {
      readonly transport: "stdio";
      readonly command: string;
      readonly args?: readonly string[];
      readonly cwd?: string;
      readonly env?: Readonly<Record<string, string>>;
    }
  | {
      readonly transport: "http" | "sse";
      readonly url: string;
      readonly headers?: Readonly<Record<string, string>>;
    };

export interface KimiPluginCommandEntry {
  readonly name: string;
  readonly path: string;
  readonly description: string;
  readonly body: string;
}

export interface KimiPluginAgentEntry {
  readonly name: string;
  readonly description: string;
  readonly whenToUse?: string;
  readonly tools?: readonly string[];
  readonly disallowedTools?: readonly string[];
  readonly roleInstructions: string;
}

export interface KimiPluginManifest {
  readonly id: string;
  readonly name: string;
  readonly displayName?: string;
  readonly version: string;
  readonly description?: string;
  readonly root: string;
  readonly skillDirs: readonly string[];
  readonly rootSkillFile?: string;
  readonly skillInstructions?: string;
  readonly systemPrompt?: string;
  readonly sessionStartSkill?: string;
  readonly commands: readonly KimiPluginCommandEntry[];
  readonly agents: readonly KimiPluginAgentEntry[];
  readonly mcpServers: Readonly<Record<string, KimiPluginMcpConfig>>;
  readonly hooks: readonly HookDefConfig[];
}

export interface KimiPluginMcpSummary {
  readonly name: string;
  readonly transport: "stdio" | "http" | "sse";
  readonly enabled: boolean;
}

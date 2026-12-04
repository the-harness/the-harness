// @unocss-include
import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { ExtensibleVariants, variant } from "@harness/variants";
import { z } from "zod";

/** Extensible variant for a plugin's installation source. */
export abstract class PluginSource extends ExtensibleVariants {
  abstract label(): string;
  abstract reference(): string;
  abstract icon(): string;
}

@variant("harness:plugins:folder")
export class FolderPluginSource extends PluginSource {
  declare readonly path: string;

  label(): string { return "Local folder"; }
  reference(): string { return this.path; }
  icon(): string { return "i-codicon-folder-library"; }
}

const source = PluginSource.schema();

const info = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
  version: z.string(),
  iconUrl: z.string().optional(),
  source,
  enabled: z.boolean(),
  activeVersion: z.string().optional(),
  activeEntries: z.record(z.string(), z.string()).optional(),
  state: z.enum(["loading", "enabled", "disabled", "failed"]),
  error: z.string().optional(),
});

export type PluginInfo = z.infer<typeof info>;

export interface PluginModule {
  setup(): void;
}

const id = z.object({ id: z.string().min(1) });

export const pluginsScope = "harness:plugins";

export const PluginsRpc = defineRpcContract("plugins", {
  install: rpc.call(source, info),
  enable: rpc.call(id, z.void()),
  disable: rpc.call(id, z.void()),
  refresh: rpc.call(id, z.void()),
  uninstall: rpc.call(id, z.void()),
});

export const PluginsStateSync = defineStateSyncContract("plugins", {
  plugins: stateSync.value(z.array(info).readonly()),
});

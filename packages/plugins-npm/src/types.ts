// @unocss-include
import { PluginSource } from "@harness/plugins/types";
import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { variant } from "@harness/variants";
import { z } from "zod";

@variant("harness:plugins-npm:source")
export class NpmPluginSource extends PluginSource {
  declare readonly spec: string;

  label(): string { return "npm"; }
  reference(): string { return this.spec; }
  icon(): string { return "i-codicon-package"; }
}

export const NpmPluginsRpc = defineRpcContract("npmPlugins", {
  checkUpdates: rpc.call(z.void(), z.void()),
  update: rpc.call(z.object({ id: z.string().min(1), version: z.string().min(1) }), z.void()),
});

export const NpmPluginsStateSync = defineStateSyncContract("npmPlugins", {
  updates: stateSync.value(z.record(z.string(), z.string()).readonly()),
});

// @unocss-include
import { ExtensionSource } from "@harness/extensions/types";
import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { variant } from "@harness/variants";
import { z } from "zod";

@variant("harness:extensions-npm:source")
export class NpmExtensionSource extends ExtensionSource.withFields({
  spec: z.string(),
}) {

  label(): string { return "npm"; }
  reference(): string { return this.spec; }
  icon(): string { return "i-codicon-package"; }
}

export const NpmExtensionsRpc = defineRpcContract("npmExtensions", {
  checkUpdates: rpc.call(z.void(), z.void()),
  update: rpc.call(z.object({ id: z.string().min(1), version: z.string().min(1) }), z.void()),
});

export const NpmExtensionsStateSync = defineStateSyncContract("npmExtensions", {
  updates: stateSync.value(z.record(z.string(), z.string()).readonly()),
});

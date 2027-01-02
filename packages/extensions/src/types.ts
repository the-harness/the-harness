// @unocss-include
import { FsPath } from "@harness/fs";
import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { ExtensibleVariants, variant } from "@harness/variants";
import { z } from "zod";

/** Extensible variant for an extension's installation source. */
export abstract class ExtensionSource extends ExtensibleVariants {
  abstract label(): string;
  abstract reference(): string;
  abstract icon(): string;
}

@variant("harness:extensions:folder")
export class FolderExtensionSource extends ExtensionSource.withFields({
  path: FsPath.schema(),
}) {

  label(): string { return "Local folder"; }
  reference(): string { return this.path.display; }
  icon(): string { return "i-codicon-folder-library"; }
}

const source = ExtensionSource.schema();

const info = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
  version: z.string(),
  dependencies: z.record(z.string(), z.string()).optional(),
  iconUrl: z.string().optional(),
  source,
  enabled: z.boolean(),
  activeVersion: z.string().optional(),
  activeEntries: z.record(z.string(), z.string()).optional(),
  state: z.enum(["loading", "enabled", "disabled", "failed"]),
  error: z.string().optional(),
});

export type ExtensionInfo = z.infer<typeof info>;

export interface ExtensionModule {
  setup(): void;
}

const id = z.object({ id: z.string().min(1) });

export const extensionsScope = "harness:extensions";

export const ExtensionsRpc = defineRpcContract("extensions", {
  install: rpc.call(source, info),
  enable: rpc.call(id, z.void()),
  disable: rpc.call(id, z.void()),
  refresh: rpc.call(id, z.void()),
  uninstall: rpc.call(id, z.void()),
});

export const ExtensionsStateSync = defineStateSyncContract("extensions", {
  extensions: stateSync.value(z.array(info).readonly()),
});

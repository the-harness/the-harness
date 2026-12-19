// @unocss-include
import { ExtensionSource } from "@harness/extensions/types";
import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { variant } from "@harness/variants";
import { z } from "zod";

export const VSCODE_EXTENSION_ID_PREFIX = "vscode:";

export function toHarnessVscodeExtensionId(vscodeId: string): string {
  return `${VSCODE_EXTENSION_ID_PREFIX}${vscodeId.toLowerCase()}`;
}

export function fromHarnessVscodeExtensionId(harnessId: string): string | undefined {
  return harnessId.startsWith(VSCODE_EXTENSION_ID_PREFIX)
    ? harnessId.slice(VSCODE_EXTENSION_ID_PREFIX.length)
    : undefined;
}

@variant("harness:extensions-vscode:source")
export class VscodeExtensionSource extends ExtensionSource {
  declare readonly extensionId: string;
  declare readonly path: string;

  label(): string {
    return "VS Code";
  }

  reference(): string {
    return this.extensionId;
  }

  icon(): string {
    return "i-codicon-extensions";
  }
}

export const VscodeCatalogEntrySchema = z.object({
  id: z.string().min(1),
  displayName: z.string().min(1),
  description: z.string().optional(),
  version: z.string(),
  publisher: z.string(),
  iconUrl: z.string().optional(),
  path: z.string(),
  sourceDir: z.string(),
  isBuiltin: z.boolean(),
  categories: z.array(z.string()).readonly(),
  extensionDependencies: z.array(z.string()).readonly(),
  extensionPack: z.array(z.string()).readonly(),
});

export type VscodeCatalogEntry = z.infer<typeof VscodeCatalogEntrySchema>;

export const VscodeContributionCommandSchema = z.object({
  command: z.string(),
  title: z.string(),
  category: z.string().optional(),
});

export const VscodeContributionSettingSchema = z.object({
  key: z.string(),
  type: z.string().optional(),
  description: z.string().optional(),
  default: z.string().optional(),
});

export const VscodeContributionViewSchema = z.object({
  container: z.string(),
  id: z.string(),
  name: z.string(),
});

export const VscodeContributionLanguageSchema = z.object({
  id: z.string(),
  aliases: z.array(z.string()).readonly().optional(),
  extensions: z.array(z.string()).readonly().optional(),
});

export const VscodeContributionThemeSchema = z.object({
  label: z.string(),
  uiTheme: z.string().optional(),
});

export const VscodeContributionKeybindingSchema = z.object({
  command: z.string(),
  key: z.string().optional(),
  mac: z.string().optional(),
  when: z.string().optional(),
});

export const VscodeExtensionContributionsSchema = z.object({
  commands: z.array(VscodeContributionCommandSchema).readonly(),
  settings: z.array(VscodeContributionSettingSchema).readonly(),
  views: z.array(VscodeContributionViewSchema).readonly(),
  languages: z.array(VscodeContributionLanguageSchema).readonly(),
  themes: z.array(VscodeContributionThemeSchema).readonly(),
  keybindings: z.array(VscodeContributionKeybindingSchema).readonly(),
});

export type VscodeExtensionContributions = z.infer<typeof VscodeExtensionContributionsSchema>;

export const VscodeExtensionDetailsSchema = z.object({
  id: z.string().min(1),
  displayName: z.string().min(1),
  description: z.string().optional(),
  version: z.string(),
  publisher: z.string(),
  iconUrl: z.string().optional(),
  path: z.string(),
  isBuiltin: z.boolean(),
  categories: z.array(z.string()).readonly(),
  license: z.string().optional(),
  repository: z.string().optional(),
  homepage: z.string().optional(),
  readme: z.string().optional(),
  changelog: z.string().optional(),
  extensionDependencies: z.array(z.string()).readonly(),
  extensionPack: z.array(z.string()).readonly(),
  contributions: VscodeExtensionContributionsSchema,
});

export type VscodeExtensionDetails = z.infer<typeof VscodeExtensionDetailsSchema>;

export const VscodeExtensionSourceConfigSchema = z.object({
  directories: z.array(z.string()).readonly(),
  defaultDirectories: z.array(z.string()).readonly(),
});

export type VscodeExtensionSourceConfig = z.infer<typeof VscodeExtensionSourceConfigSchema>;

export const VscodeExtensionsRpc = defineRpcContract("vscodeExtensions", {
  listCatalog: rpc.call(z.void(), z.array(VscodeCatalogEntrySchema).readonly()),
  getDetails: rpc.call(z.object({ id: z.string().min(1) }), VscodeExtensionDetailsSchema),
  install: rpc.call(z.object({ id: z.string().min(1) }), z.array(z.string()).readonly()),
  setDirectories: rpc.call(
    z.object({ directories: z.array(z.string()).readonly() }),
    z.void(),
  ),
  resetDirectories: rpc.call(z.void(), z.void()),
});

export const VscodeExtensionsStateSync = defineStateSyncContract("vscodeExtensions", {
  config: stateSync.value(VscodeExtensionSourceConfigSchema),
});

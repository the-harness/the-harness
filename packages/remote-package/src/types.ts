import { defineRpcContract, rpc } from "@harness/rpc";
import { z } from "zod";

export interface RemotePackageDescriptor {
  readonly id: string;
  readonly revision: string;
  readonly dependencies?: Readonly<Record<string, string>>;
}

const bundleAssetSchema = z.object({
  code: z.string(),
  contentType: z.string(),
  sha256: z.string(),
});

const bundleSchema = z.object({
  revision: z.string(),
  entry: z.string(),
  assets: z.record(z.string(), bundleAssetSchema),
  imports: z.array(z.string()).readonly(),
  css: z.string().optional(),
});

const fetchBundleResultSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("bundle"), bundle: bundleSchema }),
  z.object({ kind: z.literal("source"), entry: z.string(), revision: z.string() }),
]);

export type RemotePackageBundleAsset = z.infer<typeof bundleAssetSchema>;
export type RemotePackageBundle = z.infer<typeof bundleSchema>;
export type FetchBundleResult = z.infer<typeof fetchBundleResultSchema>;

export const RemotePackagePlatformSchema = z.enum(["browser", "node"]);
export type RemotePackagePlatform = z.infer<typeof RemotePackagePlatformSchema>;

export const RemotePackageRpc = defineRpcContract("remote-package", {
  fetchBundle: rpc.call(
    z.object({
      id: z.string().min(1),
      externals: z.array(z.string()).readonly(),
      platform: RemotePackagePlatformSchema.optional(),
    }),
    fetchBundleResultSchema,
  ),
  readFile: rpc.call(
    z.object({ id: z.string().min(1), path: z.string().min(1) }),
    z.string().nullable(),
  ),
  bundleRemote: rpc.call(
    z.object({
      harnessId: z.string().min(1),
      id: z.string().min(1),
      externals: z.array(z.string()).readonly(),
      platform: RemotePackagePlatformSchema.optional(),
    }),
    bundleSchema,
  ),
});

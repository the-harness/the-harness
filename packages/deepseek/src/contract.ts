import { ConfiguredModelSchema } from "@harness/provider-manager/contract";
import { defineRpcContract, rpc } from "@harness/rpc";
import { z } from "zod";

const HttpUrlSchema = z.string().trim().max(2048).refine((value) => {
  const url = URL.parse(value);
  return url !== null && (url.protocol === "http:" || url.protocol === "https:") &&
    !url.username && !url.password && !url.hash && !url.search;
}, "Enter an HTTP or HTTPS URL without credentials, query string, or fragment.");

export const DiscoverDeepSeekModelsSchema = z.object({
  baseUrl: HttpUrlSchema.optional(),
  apiKey: z.string().trim().max(4096).optional(),
});

export const DeepSeekCatalogContract = defineRpcContract("deepseekCatalog", {
  discover: rpc.call(DiscoverDeepSeekModelsSchema, z.array(ConfiguredModelSchema)),
});

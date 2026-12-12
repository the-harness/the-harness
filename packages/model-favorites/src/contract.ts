import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { z } from "zod";

const modelFavorite = z.object({
  provider: z.string().min(1),
  id: z.string().min(1),
}).readonly();

export type ModelFavorite = z.infer<typeof modelFavorite>;

export const ModelFavoritesRpcContract = defineRpcContract("modelFavorites", {
  set: rpc.call(z.object({ model: modelFavorite, starred: z.boolean() }), z.void()),
});

export const ModelFavoritesStateSyncContract = defineStateSyncContract("modelFavorites", {
  models: stateSync.value(z.array(modelFavorite).readonly()),
});
